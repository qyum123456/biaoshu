import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapWithConcurrency } from './concurrentSections';

test('processes all 43 document sections with bounded concurrency and preserves their order', async () => {
  const sections = Array.from({ length: 43 }, (_, index) => index);
  let active = 0;
  let maximumActive = 0;

  const results = await mapWithConcurrency(sections, 4, async (section) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise<void>((resolve) => setImmediate(resolve));
    active -= 1;
    return `section-${section}`;
  });

  assert.equal(maximumActive, 4);
  assert.deepEqual(results, sections.map((section) => `section-${section}`));
});
