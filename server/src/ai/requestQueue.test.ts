import assert from 'node:assert/strict';
import test from 'node:test';
import { createAiRequestQueue } from './requestQueue';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test('pausing a scope aborts its active request and rejects it as a pause', async () => {
  const queue = createAiRequestQueue({ limit: 1 });
  const started = deferred();
  const request = queue.enqueue(({ signal }) => new Promise<string>((_resolve, reject) => {
    started.resolve();
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }), { scopeId: 'content-generation:task-1' });

  await started.promise;
  const discarded = queue.pauseScope('content-generation:task-1');
  assert.equal(discarded, 1);
  await assert.rejects(request, (error: any) => error.code === 'AI_QUEUE_SCOPE_PAUSED');
  assert.equal(queue.getStatus().active, 0);
  assert.deepEqual(queue.getStatus().pausedScopes, ['content-generation:task-1']);

  queue.resumeScope('content-generation:task-1');
  assert.equal(await queue.enqueue(async () => 'resumed', { scopeId: 'content-generation:task-1' }), 'resumed');
});
