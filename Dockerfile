# 国内默认走 DaoCloud 公共镜像加速（https://github.com/DaoCloud/public-image-mirror）
# 海外/已配 registry-mirrors 时可覆盖：
#   --build-arg NODE_BUILD_IMAGE=node:18-bullseye \
#   --build-arg NODE_RUNTIME_IMAGE=node:18-bullseye-slim
ARG NODE_BUILD_IMAGE=m.daocloud.io/docker.io/library/node:18-bullseye
ARG NODE_RUNTIME_IMAGE=m.daocloud.io/docker.io/library/node:18-bullseye-slim

# ---------- build stage ----------
FROM ${NODE_BUILD_IMAGE} AS build
WORKDIR /app
ENV IS_DOCKER_BUILD=1
ENV PUPPETEER_SKIP_DOWNLOAD=1
COPY package.json package-lock.json* preinstall.cjs tsconfig.json requirements.txt ./
COPY src ./src
COPY markitdown_cli.py ./markitdown_cli.py
# package-lock 与 package.json 偶发不同步时 npm ci 会失败；直接 install（I14-DEPLOY）
RUN npm install --no-audit --no-fund \
 && npm run build \
 && npm prune --production

# ---------- runtime ----------
# 多阶段：FROM 前需再次声明 ARG，才能吃到 --build-arg
ARG NODE_RUNTIME_IMAGE
FROM ${NODE_RUNTIME_IMAGE} AS runtime

ENV DEBIAN_FRONTEND=noninteractive

RUN set -eux; \
  for attempt in 1 2 3 4 5; do \
    apt-get update && \
    apt-get install -y --no-install-recommends --fix-missing \
      python3 python3-venv python3-pip \
      tesseract-ocr tesseract-ocr-eng tesseract-ocr-chi-sim tesseract-ocr-chi-tra \
      ffmpeg curl wget chromium \
    && break; \
    echo "apt install failed (attempt ${attempt}), retrying..."; \
    sleep $((attempt * 5)); \
  done; \
  apt-get clean && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=build /app/requirements.txt ./requirements.txt
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package*.json ./
COPY --from=build /app/markitdown_cli.py ./markitdown_cli.py

ENV NODE_ENV=production IS_DOCKER_BUILD=1
ENV PUPPETEER_SKIP_DOWNLOAD=1
ENV PORT=3005

# Install uv for Python package management
RUN curl -LsSf https://astral.sh/uv/install.sh | sh
ENV PATH="/root/.local/bin:$PATH"

# Set Chromium path for Puppeteer
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

RUN python3 -m venv .venv \
 && .venv/bin/pip install --no-cache-dir --upgrade pip setuptools wheel \
 && .venv/bin/pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cpu --prefer-binary -r requirements.txt \
 && printf '%s\n' '#!/bin/sh' 'exec echo "markitdown shim for 0.0.1a1"' > .venv/bin/markitdown && chmod +x .venv/bin/markitdown \
 && tesseract --version \
 && rm -rf /root/.cache/pip

COPY --from=build /app/markitdown_cli.py /app/.venv/bin/markitdown
RUN chmod +x /app/.venv/bin/markitdown

EXPOSE 3005
CMD ["node","--no-warnings","dist/http-server.js"]
