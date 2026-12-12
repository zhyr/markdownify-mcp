import { describe, expect, test } from 'bun:test';
import {
  CAPABILITIES,
  IMPLEMENTED_TOOLS,
  PRODUCTION_TOOLS,
  PROTOCOL_VERSION,
  SERVICE_VERSION,
  STUB_TOOLS,
} from './toolCatalog.js';

describe('markdownify tool catalog', () => {
  test('production tools and stubs without duplicates', () => {
    expect(PRODUCTION_TOOLS.length).toBeGreaterThanOrEqual(10);
    expect(STUB_TOOLS).toContain('bing-search-to-markdown');
    expect(IMPLEMENTED_TOOLS).toEqual([...PRODUCTION_TOOLS, ...STUB_TOOLS]);
    expect(new Set(IMPLEMENTED_TOOLS).size).toBe(IMPLEMENTED_TOOLS.length);
    expect(IMPLEMENTED_TOOLS).toContain('webpage-to-markdown');
    expect(IMPLEMENTED_TOOLS).toContain('pdf-to-markdown');
  });

  test('health contract fields stay stable', () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(typeof SERVICE_VERSION).toBe('string');
    expect(SERVICE_VERSION.length).toBeGreaterThan(0);
    expect(CAPABILITIES.webpageProcessing).toBe(true);
    expect(CAPABILITIES.fileConversion).toBe(true);
  });
});
