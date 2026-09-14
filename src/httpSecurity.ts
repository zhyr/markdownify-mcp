/**
 * HTTP 层安全校验：SSRF、文件路径沙箱、请求体大小、可选共享密钥。
 * 与 stdio MCP（server.ts）及 backend urlSafety 对齐。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as dns from 'dns/promises';
import * as net from 'net';
import is_ip_private from 'private-ip';
import { URL } from 'node:url';

export class HttpSecurityError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = 'SECURITY') {
    super(message);
    this.name = 'HttpSecurityError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const MAX_BODY_BYTES = Math.min(
  parseInt(process.env.MARKDOWNIFY_MAX_BODY_BYTES || String(2 * 1024 * 1024), 10) || 2 * 1024 * 1024,
  10 * 1024 * 1024
);

function isBlockedIPv4(ip: string): boolean {
  const parts = ip.split('.').map((x) => parseInt(x, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  // RFC2544 / Clash fake-ip：字面量与 DNS 结果一律拒绝，不做例外
  if (a === 198 && b >= 18 && b <= 19) return true;
  return false;
}

function isBlockedIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb')
  ) {
    return true;
  }
  const m = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (m) return isBlockedIPv4(m[1]);
  return false;
}

function isBlockedIP(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) return isBlockedIPv4(ip);
  if (v === 6) return isBlockedIPv6(ip);
  return true;
}

const BLOCKED_HOSTNAMES = new Set(['localhost', 'metadata.google.internal', 'metadata.goog']);

/** 校验出站抓取 URL，防止 SSRF */
export async function assertSafeFetchUrl(raw: string): Promise<URL> {
  const trimmed = (raw || '').trim();
  if (!trimmed) throw new HttpSecurityError('URL 不能为空', 400, 'UNSAFE_URL');

  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    throw new HttpSecurityError('URL 格式无效', 400, 'UNSAFE_URL');
  }

  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new HttpSecurityError('仅允许 http / https', 400, 'UNSAFE_URL');
  }

  const host = u.hostname.toLowerCase();
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new HttpSecurityError('禁止访问本机/内网主机名', 403, 'UNSAFE_URL');
  }

  if (is_ip_private(host) || (net.isIP(host) && isBlockedIP(host))) {
    throw new HttpSecurityError('禁止访问私网/本机地址', 403, 'UNSAFE_URL');
  }

  try {
    const records = await dns.lookup(host, { all: true });
    for (const r of records) {
      if (isBlockedIP(r.address) || is_ip_private(r.address)) {
        throw new HttpSecurityError('URL 解析到私网/本机地址，已拒绝', 403, 'UNSAFE_URL');
      }
    }
  } catch (e) {
    if (e instanceof HttpSecurityError) throw e;
    throw new HttpSecurityError('无法解析主机名', 400, 'UNSAFE_URL');
  }

  return u;
}

function defaultAllowedRoots(): string[] {
  const fromEnv = (process.env.MARKDOWNIFY_ALLOWED_FILE_ROOTS || process.env.MD_SHARE_DIR || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const defaults = [
    '/app/frontend/public/uploads',
    path.resolve(process.cwd(), '../frontend/public/uploads'),
    path.resolve(process.cwd(), '../shared/uploads'),
    path.resolve(process.cwd(), 'uploads'),
    path.resolve(process.cwd(), 'tmp'),
    '/tmp',
    // macOS / 各平台临时目录（multer / os.tmpdir）
    os.tmpdir(),
  ];
  return [...fromEnv, ...defaults].map((p) => path.resolve(p));
}

/** 限制 filePath 必须在允许根目录内（防任意读盘） */
export function assertSafeFilePath(filePath: string): string {
  if (!filePath || typeof filePath !== 'string') {
    throw new HttpSecurityError('filePath 无效', 400, 'UNSAFE_PATH');
  }
  if (filePath.includes('\0')) {
    throw new HttpSecurityError('filePath 含非法字符', 400, 'UNSAFE_PATH');
  }

  const resolved = path.resolve(filePath);
  const roots = defaultAllowedRoots();
  const ok = roots.some((root) => resolved === root || resolved.startsWith(root + path.sep));
  if (!ok) {
    throw new HttpSecurityError('filePath 不在允许的目录内', 403, 'UNSAFE_PATH');
  }

  // 拒绝明显敏感系统路径（即使误配 root）
  const lower = resolved.toLowerCase();
  if (
    lower === '/etc/passwd' ||
    lower.startsWith('/etc/') ||
    lower.startsWith('/proc/') ||
    lower.startsWith('/sys/') ||
    lower.includes('/.ssh/') ||
    lower.includes('/.env')
  ) {
    throw new HttpSecurityError('禁止访问系统敏感路径', 403, 'UNSAFE_PATH');
  }

  if (!fs.existsSync(resolved)) {
    throw new HttpSecurityError('文件不存在', 404, 'NOT_FOUND');
  }

  return resolved;
}

/** 读取请求体，带大小上限 */
export function readRequestBody(req: import('http').IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new HttpSecurityError(`请求体过大（上限 ${maxBytes} 字节）`, 413, 'BODY_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * 可选共享密钥：设置 MARKDOWNIFY_MCP_TOKEN 后，要求
 * Authorization: Bearer <token> 或 X-Markdownify-Token
 */
export function assertOptionalSharedSecret(req: import('http').IncomingMessage): void {
  const expected = (process.env.MARKDOWNIFY_MCP_TOKEN || '').trim();
  if (!expected) return;

  const auth = req.headers.authorization || '';
  const headerToken = (req.headers['x-markdownify-token'] as string) || '';
  let provided = headerToken.trim();
  if (auth.toLowerCase().startsWith('bearer ')) {
    provided = auth.slice(7).trim();
  }
  if (provided !== expected) {
    throw new HttpSecurityError('未授权访问 MCP', 401, 'UNAUTHORIZED');
  }
}

export function corsOriginHeader(): string {
  const origins = (process.env.CORS_ORIGINS || '').trim();
  if (!origins || origins === '*') {
    // 内网服务默认不开放浏览器跨域；留空表示不设 * 
    return '';
  }
  // 多 origin 时由调用方按请求 Origin 匹配；此处返回列表首个作简单策略
  return origins.split(',')[0].trim();
}
