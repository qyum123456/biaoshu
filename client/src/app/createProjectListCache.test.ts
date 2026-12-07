import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeCreatedProjectIntoList } from './createProjectListCache';

describe('mergeCreatedProjectIntoList', () => {
  it('prepends a new project when the list is empty or missing', () => {
    assert.deepEqual(mergeCreatedProjectIntoList(undefined, { id: 3, name: 'A' }), [{ id: 3, name: 'A' }]);
    assert.deepEqual(mergeCreatedProjectIntoList([], { id: 3, name: 'A' }), [{ id: 3, name: 'A' }]);
  });

  it('keeps the created project at the front without duplicating', () => {
    const prev = [{ id: 1, name: 'old' }, { id: 2, name: 'mid' }];
    assert.deepEqual(mergeCreatedProjectIntoList(prev, { id: 9, name: 'new' }), [
      { id: 9, name: 'new' },
      { id: 1, name: 'old' },
      { id: 2, name: 'mid' },
    ]);
    assert.deepEqual(mergeCreatedProjectIntoList([{ id: 9, name: 'stale' }], { id: 9, name: 'fresh' }), [
      { id: 9, name: 'fresh' },
    ]);
  });
});
