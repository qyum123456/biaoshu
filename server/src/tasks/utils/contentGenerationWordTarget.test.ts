import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildChapterContentMessages,
  buildContentExpansionMessages,
  computeGenerationWordTarget,
  normalizeOutlineWordControlSnapshot,
} from './contentGenerationHelpers';

test('allocates initial chapter targets from a minimum-only document target', () => {
  const wordControl = normalizeOutlineWordControlSnapshot({ minWords: 1000 });
  const generationTarget = computeGenerationWordTarget(wordControl, 4);
  const messages = buildChapterContentMessages({
    chapter: { id: '1.1', title: 'Service', description: 'Service description' },
    wordControl,
    generationTarget,
  });
  const joined = messages.map((message) => message.content).join('\n');

  assert.equal(generationTarget, 275);
  assert.match(joined, /275/);
});

test('never budgets initial generation below the configured minimum when max and min are close', () => {
  const wordControl = normalizeOutlineWordControlSnapshot({ minWords: 1800, maxWords: 2000 });
  assert.equal(computeGenerationWordTarget(wordControl, 4), 495);
});

test('does not repeat unrelated chapters in every local expansion request', () => {
  const messages = buildContentExpansionMessages({
    outlineData: { outline: [
      { id: 'target', title: 'Current service', description: '', children: [] },
      { id: 'unrelated', title: 'Unrelated chapter with a large amount of text', description: 'irrelevant', children: [] },
    ] },
    context: {
      item: { id: 'target', title: 'Current service', description: 'Service measures' },
      parentChapters: [],
      siblingChapters: [],
      content: 'Existing service content',
    } as any,
    currentContent: 'Existing service content',
    currentWords: 10,
    targetWords: 30,
  });

  assert.equal(messages.some((message) => message.content.includes('Unrelated chapter')), false);
  assert.ok(messages.some((message) => message.content.includes('Current service')));
});
