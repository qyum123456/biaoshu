import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FastifyRequest } from 'fastify';
import { collectParsedImports } from './multipart';
import { setFileParserSettingsLoader } from './parser';

test('parses multipart documents with bounded concurrency and preserves upload order', async () => {
  let activeParsers = 0;
  let maxActiveParsers = 0;
  setFileParserSettingsLoader(async () => {
    activeParsers += 1;
    maxActiveParsers = Math.max(maxActiveParsers, activeParsers);
    await new Promise((resolve) => setTimeout(resolve, 20));
    activeParsers -= 1;
    return { provider: 'local', mineruToken: '', model: 'vlm', ocr: true, formula: true, table: true, language: 'ch' };
  });

  const parts = Array.from({ length: 5 }, (_, index) => ({
    filename: `file-${index + 1}.txt`,
    toBuffer: async () => Buffer.from(`content ${index + 1}`),
  }));
  const request = {
    async *files() {
      yield* parts;
    },
  } as unknown as FastifyRequest;

  try {
    const result = await collectParsedImports(request);
    assert.equal(maxActiveParsers, 3);
    assert.deepEqual(result.docs.map((doc) => doc.fileName), parts.map((part) => part.filename));
    assert.deepEqual(result.docs.map((doc) => doc.markdown.trim()), parts.map((_, index) => `content ${index + 1}`));
  } finally {
    setFileParserSettingsLoader(async () => ({
      provider: 'local', mineruToken: '', model: 'vlm', ocr: true, formula: true, table: true, language: 'ch',
    }));
  }
});
