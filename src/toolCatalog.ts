/** Markdownify MCP 工具目录（供 http-server 与契约测试共用） */

export const SERVICE_VERSION = process.env.npm_package_version || '1.3.2';

/** 后端主路径真实可用的工具（不含诚实失败 stub） */
export const PRODUCTION_TOOLS = [
  'webpage-to-markdown',
  'youtube-to-markdown',
  'pdf-to-markdown',
  'image-to-markdown',
  'audio-to-markdown',
  'video-to-markdown',
  'docx-to-markdown',
  'xlsx-to-markdown',
  'pptx-to-markdown',
  'get-markdown-file',
] as const;

/** 路由已挂载但会诚实失败的 stub（勿当生产能力） */
export const STUB_TOOLS = ['bing-search-to-markdown'] as const;

export const IMPLEMENTED_TOOLS = [...PRODUCTION_TOOLS, ...STUB_TOOLS] as const;

/** 与 backend MarkdownifyService.features 对齐的能力位图 */
export const CAPABILITIES = {
  webpageProcessing: true,
  youtubeProcessing: true,
  fileConversion: true,
  audioTranscription: true,
  videoConversion: true,
} as const;

export const PROTOCOL_VERSION = 1;
