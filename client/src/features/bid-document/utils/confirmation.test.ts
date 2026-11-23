import assert from 'node:assert/strict';
import test from 'node:test';
import { getConfirmationCheck } from './confirmation';

function baseSnapshot() {
  return {
    outputPolicy: { outputMode: 'pending_review', outputs: [{ outputId: 'out-1' }], unresolved: ['请确认商务标和技术标是否分开'] },
    parts: [{ partId: 'part-1' }],
    nodes: [{ nodeId: 'node-1' }],
    unresolvedItems: [
      { id: 'block-1', severity: 'error', message: '有一条来源引用不能核实', resolved: false },
      { id: 'warn-1', severity: 'warning', message: '表格只是提示，没有重建结构', resolved: false },
      { id: 'done-1', severity: 'error', message: '已人工解决', resolved: true },
    ],
  };
}

test('blocks confirmation for pending output policy and unresolved errors, but shows warnings separately', () => {
  const check = getConfirmationCheck(baseSnapshot());
  assert.equal(check.canConfirm, false);
  assert.ok(check.blockers.includes('请确认商务标和技术标是否分开'));
  assert.ok(check.blockers.includes('有一条来源引用不能核实'));
  assert.equal(check.blockers.some(message => message.includes('只是提示')), false);
});

test('allows confirmation only when structure and output policy are complete and blockers are resolved', () => {
  const snapshot = baseSnapshot();
  snapshot.outputPolicy.outputMode = 'multiple_documents';
  snapshot.outputPolicy.unresolved = [];
  snapshot.unresolvedItems[0].resolved = true;
  const check = getConfirmationCheck(snapshot);
  assert.deepEqual(check, { canConfirm: true, blockers: [] });
});

test('reports missing structure and malformed snapshots as confirmation blockers', () => {
  assert.equal(getConfirmationCheck(null).canConfirm, false);
  const check = getConfirmationCheck({ outputPolicy: { outputMode: 'single_document', outputs: [], unresolved: [] }, parts: [], nodes: [], unresolvedItems: [] });
  assert.equal(check.canConfirm, false);
  assert.equal(check.blockers.length, 3);
});
