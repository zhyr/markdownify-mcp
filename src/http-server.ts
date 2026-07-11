/// <reference types="node" />
import * as http from 'http';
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
    res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Markdownify-Token");
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, traceId: string) {
  applyCors(res);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "X-Trace-Id": traceId });
  res.end(JSON.stringify(body));
}

function handleSecurityError(res: http.ServerResponse, error: unknown, traceId: string): boolean {
  if (error instanceof HttpSecurityError) {
    sendJson(res, error.statusCode, { error: error.message, code: error.code, traceId }, traceId);
    return true;
  }
  return false;
}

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
      sendJson(res, 200, {
        status: "OK",
        service: "Markdownify MCP HTTP Server",
        version: process.env.npm_package_version || "1.3.0",
      }, traceId);
      logBoth(`[${traceId}] 响应: 200 ${pathName}`);
      return;
    }

    assertOptionalSharedSecret(req);

    if (pathName.startsWith("/tools/")) {
      try {
        const body = await readRequestBody(req);
        const data = body ? JSON.parse(body) : {};
        const tool = pathName.replace("/tools/", "");
        logBoth(`[${traceId}] [MCP] 工具调用: ${tool}`);

        let result: { text: string };
        switch (tool) {
          case "webpage-to-markdown":
          case "youtube-to-markdown": {
            await assertSafeFetchUrl(data.url);
            result = await Markdownify.toMarkdown({ url: data.url });
            break;
          }
          case "pdf-to-markdown":
          case "image-to-markdown": {
            const safePath = assertSafeFilePath(data.filePath);
            logBoth(`[${traceId}] [MCP] 解析文件: ${safePath}`);
            result = await Markdownify.toMarkdown({ filePath: safePath });
            break;
          }
          case "audio-to-markdown":
          case "video-to-markdown": {
            // 契约占位：明确未实现，避免静默假成功
            sendJson(res, 501, {
              error: `工具未实现: ${tool}`,
              code: 'NOT_IMPLEMENTED',
              traceId,
            }, traceId);
            return;
          }
          default:
            throw new HttpSecurityError(`未知或未实现的工具: ${tool}`, 400, 'UNKNOWN_TOOL');
        }

        sendJson(res, 200, { markdown: result.text, traceId }, traceId);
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

    // YouTube 显式未实现（backend 有 fallback）
    if (pathName === "/youtube" && req.method === "POST") {
      sendJson(res, 501, { error: "YouTube 转换未在 MCP HTTP 实现，请走 backend fallback", code: "NOT_IMPLEMENTED", traceId }, traceId);
      return;
    }

    if (pathName === "/convert" && req.method === "POST") {
      sendJson(res, 501, { error: "通用 /convert 未实现", code: "NOT_IMPLEMENTED", traceId }, traceId);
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
  logBoth(`Markdownify MCP HTTP服务器运行在 http://0.0.0.0:${PORT} (v1.3.0)`);
});
