import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PROJECT_LIST_POLL_MS, projectListRefetchIntervalMs } from './projectListRefresh';

describe('projectListRefetchIntervalMs', () => {
  it('polls while any project is still below 100% or marked in progress', () => {
    assert.equal(projectListRefetchIntervalMs([{ status: 'completed', progress: 85 }]), PROJECT_LIST_POLL_MS);
    assert.equal(projectListRefetchIntervalMs([{ status: 'active', progress: 100 }]), PROJECT_LIST_POLL_MS);
    assert.equal(projectListRefetchIntervalMs([{ status: 'draft', progress: 0 }]), PROJECT_LIST_POLL_MS);
  });

  it('stops polling when every project is complete at 100%', () => {
    assert.equal(projectListRefetchIntervalMs([{ status: 'completed', progress: 100 }]), false);
    assert.equal(projectListRefetchIntervalMs([]), false);
    assert.equal(projectListRefetchIntervalMs(undefined), false);
  });
});
