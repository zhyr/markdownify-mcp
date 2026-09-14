/// <reference types="node" />
import * as http from 'http';
import * as path from 'path';
import * as url from 'url';
import { Markdownify } from "./Markdownify.js";
import { randomUUID } from "crypto";
import { logger } from "./utils/logger.js";
import { ensurePythonDepsReady } from "./utils/python-check.js";
import {
  assertOptionalSharedSecret,
  assertSafeFetchUrl,
  assertSafeFilePath,
  corsOriginHeader,
  HttpSecurityError,
  readRequestBody,
} from "./httpSecurity.js";

ensurePythonDepsReady();

const SERVICE_VERSION = process.env.npm_package_version || "1.3.2";

/** 后端主路径真实可用的工具（不含诚实失败 stub） */
const PRODUCTION_TOOLS = [
  "webpage-to-markdown",
  "youtube-to-markdown",
  "pdf-to-markdown",
  "image-to-markdown",
  "audio-to-markdown",
  "video-to-markdown",
  "docx-to-markdown",
  "xlsx-to-markdown",
  "pptx-to-markdown",
  "get-markdown-file",
] as const;

/** 路由已挂载但会诚实失败的 stub（勿当生产能力） */
const STUB_TOOLS = ["bing-search-to-markdown"] as const;

const IMPLEMENTED_TOOLS = [...PRODUCTION_TOOLS, ...STUB_TOOLS] as const;

/** 与 backend MarkdownifyService.features 对齐的能力位图 */
const CAPABILITIES = {
  webpageProcessing: true,
  youtubeProcessing: true,
  fileConversion: true,
  audioTranscription: true,
  videoConversion: true,
} as const;

const PROTOCOL_VERSION = 1;

function logBoth(...args: any[]) {
  logger.info(...args);
  console.log(...args);
}

function getErrorMessage(error: any) {
  return error?.message || String(error);
}

function applyCors(res: http.ServerResponse) {
  const origin = corsOriginHeader();
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "POST, GET, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Markdownify-Token");
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, traceId: string) {
  applyCors(res);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "X-Trace-Id": traceId });
  res.end(JSON.stringify(body));
}

function sendHeadOk(res: http.ServerResponse) {
  applyCors(res);
  res.writeHead(200);
  res.end();
}

function handleSecurityError(res: http.ServerResponse, error: unknown, traceId: string): boolean {
  if (error instanceof HttpSecurityError) {
    sendJson(res, error.statusCode, { error: error.message, code: error.code, traceId }, traceId);
    return true;
  }
  return false;
}

/** 兼容 filePath / filepath */
function resolveFilePathFromBody(data: Record<string, unknown>): string {
  const raw = data.filePath ?? data.filepath;
  if (typeof raw !== "string" || !raw.trim()) {
    throw new HttpSecurityError("filePath is required", 400, "MISSING_FILEPATH");
  }
  return assertSafeFilePath(raw);
}

function mediaTimeoutMs(filePath: string): number {
  return /\.(mp3|wav|m4a|flac|ogg|aac|wma|mp4|webm|mov|avi|mkv|m4v)$/i.test(filePath)
    ? 120_000
    : 30_000;
}

async function convertLocalFile(
  filePath: string,
  opts?: { timeoutMs?: number },
): Promise<{ text: string; path?: string }> {
  return Markdownify.toMarkdown({
    filePath,
    timeoutMs: opts?.timeoutMs ?? mediaTimeoutMs(filePath),
  });
}

/**
 * /convert：按扩展名 / MIME 路由到 markitdown
 */
async function handleGenericConvert(data: Record<string, unknown>): Promise<{ text: string }> {
  const safePath = resolveFilePathFromBody(data);
  const originalname = typeof data.originalname === "string" ? data.originalname : "";
  const mimeType = typeof data.mimeType === "string" ? data.mimeType.toLowerCase() : "";
  const ext = path.extname(originalname || safePath).toLowerCase();

  // URL 型：若误传 url 到 convert，走网页
  if (typeof data.url === "string" && data.url.trim()) {
    await assertSafeFetchUrl(data.url);
    return Markdownify.toMarkdown({ url: data.url });
  }

  const isAudio =
    mimeType.startsWith("audio/") ||
    /\.(mp3|wav|m4a|flac|ogg|aac|wma)$/i.test(ext);
  const isVideo =
    mimeType.startsWith("video/") ||
    /\.(mp4|webm|mov|avi|mkv|m4v)$/i.test(ext);

  return convertLocalFile(safePath, {
    timeoutMs: isAudio || isVideo ? 120_000 : 60_000,
  });
}

const HEAD_OK_PATHS = new Set([
  "/health",
  "/api/health",
  "/webpage",
  "/youtube",
  "/convert",
  "/tools",
]);

const server = http.createServer(async (req, res) => {
  const traceId = randomUUID();
  logBoth(`[${traceId}] 收到请求:`, req.method, req.url);

  if (req.method === "OPTIONS") {
    applyCors(res);
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = url.parse(req.url || "", true);
  const pathName = parsedUrl.pathname || "";

  try {
    // 健康检查免鉴权
    if (pathName === "/health" || pathName === "/api/health") {
      if (req.method === "HEAD") {
        sendHeadOk(res);
        return;
      }
      sendJson(res, 200, {
        status: "OK",
        service: "Markdownify MCP HTTP Server",
        version: SERVICE_VERSION,
        protocolVersion: PROTOCOL_VERSION,
        tools: IMPLEMENTED_TOOLS,
        productionTools: PRODUCTION_TOOLS,
        stubs: STUB_TOOLS,
        capabilities: CAPABILITIES,
      }, traceId);
      logBoth(`[${traceId}] 响应: 200 ${pathName}`);
      return;
    }

    // 后端健康探针：HEAD /webpage|/youtube|/convert|/tools/*
    if (req.method === "HEAD") {
      if (HEAD_OK_PATHS.has(pathName) || pathName.startsWith("/tools/")) {
        sendHeadOk(res);
        logBoth(`[${traceId}] 响应: 200 HEAD ${pathName}`);
        return;
      }
      applyCors(res);
      res.writeHead(404);
      res.end();
      return;
    }

    assertOptionalSharedSecret(req);

    if (pathName === "/tools" && req.method === "GET") {
      sendJson(res, 200, {
        tools: IMPLEMENTED_TOOLS,
        productionTools: PRODUCTION_TOOLS,
        stubs: STUB_TOOLS,
        version: SERVICE_VERSION,
        protocolVersion: PROTOCOL_VERSION,
        capabilities: CAPABILITIES,
        traceId,
      }, traceId);
      return;
    }

    if (pathName.startsWith("/tools/")) {
      try {
        const body = await readRequestBody(req);
        const data = body ? JSON.parse(body) : {};
        const tool = pathName.replace("/tools/", "");
        logBoth(`[${traceId}] [MCP] 工具调用: ${tool}`);

        let result: { text: string; path?: string };
        switch (tool) {
          case "webpage-to-markdown": {
            await assertSafeFetchUrl(data.url);
            result = await Markdownify.toMarkdown({ url: data.url });
            break;
          }
          case "youtube-to-markdown": {
            await assertSafeFetchUrl(data.url);
            result = await Markdownify.youtubeToMarkdown(String(data.url));
            break;
          }
          case "bing-search-to-markdown": {
            result = await Markdownify.bingSearchToMarkdown(String(data.query || data.url || ""));
            break;
          }
          case "pdf-to-markdown":
          case "image-to-markdown":
          case "docx-to-markdown":
          case "xlsx-to-markdown":
          case "pptx-to-markdown": {
            const safePath = resolveFilePathFromBody(data);
            logBoth(`[${traceId}] [MCP] 解析文件: ${safePath}`);
            result = await convertLocalFile(safePath, { timeoutMs: 60_000 });
            break;
          }
          case "audio-to-markdown":
          case "video-to-markdown": {
            const safePath = resolveFilePathFromBody(data);
            logBoth(`[${traceId}] [MCP] 解析媒体: ${safePath}`);
            result = await convertLocalFile(safePath, { timeoutMs: 120_000 });
            break;
          }
          case "get-markdown-file": {
            const safePath = resolveFilePathFromBody(data);
            logBoth(`[${traceId}] [MCP] 读取 Markdown: ${safePath}`);
            result = await Markdownify.get({ filePath: safePath });
            break;
          }
          default:
            throw new HttpSecurityError(`未知或未实现的工具: ${tool}`, 400, 'UNKNOWN_TOOL');
        }

        const payload: Record<string, unknown> = {
          markdown: result.text,
          text: result.text,
          traceId,
        };
        if ("path" in result && (result as { path?: string }).path) {
          payload.path = (result as { path: string }).path;
        }
        sendJson(res, 200, payload, traceId);
        logBoth(`[${traceId}] 响应: 200 ${pathName}`);
      } catch (error: any) {
        if (handleSecurityError(res, error, traceId)) return;
        logBoth(`[${traceId}] 处理 /tools/xxx 出错:`, error);
        sendJson(res, 400, { error: getErrorMessage(error) || "无效的请求数据", traceId }, traceId);
      }
      return;
    }

    // 兼容老路由
    if (pathName === "/webpage" && req.method === "POST") {
      try {
        const body = await readRequestBody(req);
        const data = JSON.parse(body || "{}");
        await assertSafeFetchUrl(data.url);
        const result = await Markdownify.toMarkdown({ url: data.url });
        if (!result.text || result.text.trim().length < 10) {
          logBoth(`[${traceId}] 警告: 返回内容过短或为空`);
        }
        sendJson(res, 200, { markdown: result.text, traceId }, traceId);
        logBoth(`[${traceId}] 响应: 200 ${pathName}`);
      } catch (error: any) {
        if (handleSecurityError(res, error, traceId)) return;
        logBoth(`[${traceId}] 处理 /webpage 出错:`, error);
        let statusCode = 500;
        let errorMessage = "服务器内部错误";
        if (error.message?.includes("timeout")) {
          statusCode = 408;
          errorMessage = "请求超时，请稍后重试";
        } else if (error.message?.includes("无法获取网页内容") || error.message?.includes("HTTP")) {
          statusCode = 502;
          errorMessage = "无法获取网页内容";
        } else if (error.message?.includes("无效")) {
          statusCode = 400;
          errorMessage = "无效的请求数据";
        }
        sendJson(res, statusCode, { error: errorMessage, traceId }, traceId);
      }
      return;
    }

    if (pathName === "/youtube" && req.method === "POST") {
      try {
        const body = await readRequestBody(req);
        const data = JSON.parse(body || "{}");
        await assertSafeFetchUrl(data.url);
        // 直连 youtubeToMarkdown，禁止走通用 Puppeteer/toMarkdown 冒充转写
        const result = await Markdownify.youtubeToMarkdown(String(data.url));
        if (!result.text || result.text.trim().length < 40) {
          sendJson(res, 503, { error: "YouTube 字幕过短或为空", traceId }, traceId);
          return;
        }
        if (/^#\s*YouTube视频:/.test(result.text.trim()) && result.text.includes("\n\n...")) {
          sendJson(res, 503, { error: "拒绝 mock YouTube 占位文稿", traceId }, traceId);
          return;
        }
        sendJson(res, 200, { markdown: result.text, traceId }, traceId);
        logBoth(`[${traceId}] 响应: 200 ${pathName}`);
      } catch (error: any) {
        if (handleSecurityError(res, error, traceId)) return;
        logBoth(`[${traceId}] 处理 /youtube 出错:`, error);
        sendJson(res, 503, { error: getErrorMessage(error) || "YouTube 转换失败", traceId }, traceId);
      }
      return;
    }

    if (pathName === "/convert" && req.method === "POST") {
      try {
        const body = await readRequestBody(req);
        const data = JSON.parse(body || "{}");
        const result = await handleGenericConvert(data);
        sendJson(res, 200, { markdown: result.text, traceId }, traceId);
        logBoth(`[${traceId}] 响应: 200 ${pathName}`);
      } catch (error: any) {
        if (handleSecurityError(res, error, traceId)) return;
        logBoth(`[${traceId}] 处理 /convert 出错:`, error);
        sendJson(res, 500, { error: getErrorMessage(error) || "文件转换失败", traceId }, traceId);
      }
      return;
    }

    sendJson(res, 404, { error: "未找到路由", traceId }, traceId);
  } catch (error: any) {
    if (handleSecurityError(res, error, traceId)) return;
    logBoth(`[${traceId}] 服务器错误:`, error);
    sendJson(res, 500, { error: "服务器内部错误", traceId }, traceId);
  }
});

const PORT = parseInt(process.env.PORT || process.env.HTTP_PORT || '3005', 10);
server.listen(PORT, '0.0.0.0', () => {
  logBoth(`Markdownify MCP HTTP服务器运行在 http://0.0.0.0:${PORT} (v${SERVICE_VERSION})`);
  logBoth(`已实现工具: ${IMPLEMENTED_TOOLS.join(", ")}`);
});
