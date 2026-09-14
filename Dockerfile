# 默认 bookworm：bullseye-security 在 CDN 上常出现包版本 404（见构建日志 Failed to fetch ... 404）。
# 国内若需镜像可覆盖，例如：
#   --build-arg NODE_BUILD_IMAGE=m.daocloud.io/docker.io/library/node:20-bookworm \
#   --build-arg NODE_RUNTIME_IMAGE=m.daocloud.io/docker.io/library/node:20-bookworm-slim \
#   --build-arg APT_MIRROR=mirrors.aliyun.com
ARG NODE_BUILD_IMAGE=node:20-bookworm
ARG NODE_RUNTIME_IMAGE=node:20-bookworm-slim
ARG APT_MIRROR=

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
ARG APT_MIRROR
FROM ${NODE_RUNTIME_IMAGE} AS runtime

ARG APT_MIRROR
ENV DEBIAN_FRONTEND=noninteractive

# 可选换源；勿用 --fix-missing；循环失败必须 exit；每次重试清空 lists 再 update
RUN set -eux; \
  if [ -n "${APT_MIRROR}" ]; then \
    if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      sed -i "s|deb.debian.org|${APT_MIRROR}|g; s|security.debian.org|${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources; \
    fi; \
    if [ -f /etc/apt/sources.list ]; then \
      sed -i "s|deb.debian.org|${APT_MIRROR}|g; s|security.debian.org|${APT_MIRROR}|g" /etc/apt/sources.list; \
    fi; \
  fi; \
  ok=0; \
  for attempt in 1 2 3 4 5; do \
    rm -rf /var/lib/apt/lists/*; \
    if apt-get update \
      && apt-get install -y --no-install-recommends \
        python3 python3-venv python3-pip \
        tesseract-ocr tesseract-ocr-eng tesseract-ocr-chi-sim tesseract-ocr-chi-tra \
        ffmpeg curl wget chromium ca-certificates; then \
      ok=1; \
      break; \
    fi; \
    echo "apt install failed (attempt ${attempt}), retrying..."; \
    sleep $((attempt * 5)); \
  done; \
  test "$ok" = "1"; \
  command -v python3; \
  python3 --version; \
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
