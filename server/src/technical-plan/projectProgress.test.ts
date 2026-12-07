import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeProjectProgress,
  effectiveProgressStep,
  previousStepProgress,
  summarizeGenerationProgress,
  type OutlineNodeForProgress,
} from './projectProgress';

function node(partial: OutlineNodeForProgress): OutlineNodeForProgress {
  return partial;
}

describe('summarizeGenerationProgress', () => {
  it('treats a whole form as one leaf and ignores empty hidden format fields', () => {
    const nodes: OutlineNodeForProgress[] = [
      node({
        nodeId: 'format-part-1',
        title: '投标函',
        content: '致采购人：我方参加投标。',
        contentMode: 'template-fill',
        hiddenFromOutline: false,
        formatMetadataJson: {
          templateFillKind: 'form',
          sourceTemplate: { body: '致：（采购人）\n投标供应商名称：____', kind: 'extracted-markdown' },
        },
      }),
      node({
        nodeId: 'format-part-1-field-1',
        parentNodeId: 'format-part-1',
        title: '项目名称',
        content: '',
        contentMode: 'template-fill',
        hiddenFromOutline: true,
        formatMetadataJson: { templateFillKind: 'field' },
      }),
      node({
        nodeId: 'format-part-1-field-2',
        parentNodeId: 'format-part-1',
        title: '投标价人民币小写',
        content: '',
        contentMode: 'template-fill',
        hiddenFromOutline: true,
        formatMetadataJson: { templateFillKind: 'field' },
      }),
      node({
        nodeId: 'chapter-1',
        title: '服务方案',
        content: '详细服务方案正文。',
        contentMode: 'ai-generate',
        hiddenFromOutline: false,
      }),
    ];
    const summary = summarizeGenerationProgress(nodes);
    assert.deepEqual(summary, { isComplete: true, leafTotal: 2, leafFilled: 2 });
    assert.equal(computeProjectProgress({ step: 'content-edit', summary }), 100);
  });

  it('defaults missing hidden flags on format field IDs the same way as outline loading', () => {
    const nodes: OutlineNodeForProgress[] = [
      node({
        nodeId: 'format-part-1',
        title: '投标函',
        content: '已填写的投标函正文。',
        contentMode: 'template-fill',
        formatMetadataJson: {
          templateFillKind: 'form',
          sourceTemplate: { body: '投标函模板 ____', kind: 'extracted-markdown' },
        },
      }),
      node({
        nodeId: 'format-part-1-field-1',
        parentNodeId: 'format-part-1',
        title: '项目名称',
        content: '',
        contentMode: 'template-fill',
        formatMetadataJson: { templateFillKind: 'field' },
      }),
    ];
    const summary = summarizeGenerationProgress(nodes);
    assert.equal(summary.isComplete, true);
    assert.equal(summary.leafTotal, 1);
  });

  it('is incomplete when a visible generation leaf is still empty', () => {
    const nodes: OutlineNodeForProgress[] = [
      node({
        nodeId: 'chapter-1',
        title: '服务方案',
        content: '已生成。',
        contentMode: 'ai-generate',
        hiddenFromOutline: false,
      }),
      node({
        nodeId: 'chapter-2',
        title: '售后服务',
        content: '   ',
        contentMode: 'ai-generate',
        hiddenFromOutline: false,
      }),
    ];
    const summary = summarizeGenerationProgress(nodes);
    assert.deepEqual(summary, { isComplete: false, leafTotal: 2, leafFilled: 1 });
    assert.equal(computeProjectProgress({ step: 'content-edit', summary }), 83);
  });

  it('returns not complete when the outline is empty', () => {
    assert.deepEqual(summarizeGenerationProgress([]), { isComplete: false, leafTotal: 0, leafFilled: 0 });
  });
});

describe('computeProjectProgress', () => {
  it('returns 100 when generation is complete even if the project was never exported', () => {
    const summary = { isComplete: true, leafTotal: 4, leafFilled: 4 };
    assert.equal(computeProjectProgress({ step: 'content-edit', summary }), 100);
  });

  it('interpolates content-edit progress by filled generation leaves', () => {
    const summary = { isComplete: false, leafTotal: 10, leafFilled: 0 };
    assert.equal(computeProjectProgress({ step: 'content-edit', summary }), 65);
    assert.equal(computeProjectProgress({ step: 'content-edit', summary: { ...summary, leafFilled: 5 } }), 83);
    assert.equal(computeProjectProgress({ step: 'content-edit', summary: { ...summary, leafFilled: 10 } }), 100);
  });

  it('interpolates earlier steps with task progress and otherwise uses the step floor', () => {
    const summary = { isComplete: false, leafTotal: 0, leafFilled: 0 };
    assert.equal(computeProjectProgress({ step: 'bid-analysis', summary }), 25);
    assert.equal(computeProjectProgress({ step: 'bid-analysis', summary, taskProgress: 50 }), 18);
    assert.equal(computeProjectProgress({ step: 'document-analysis', summary }), 10);
    assert.equal(previousStepProgress('content-edit'), 65);
  });

  it('uses the running task type as the effective step', () => {
    assert.equal(effectiveProgressStep('global-facts', 'content-generation'), 'content-edit');
    assert.equal(effectiveProgressStep('bid-analysis', undefined), 'bid-analysis');
    assert.equal(effectiveProgressStep(undefined, undefined), '');
  });
});

describe('list/stats content marker', () => {
  it('treats the list/stats content marker as filled without needing full chapter bodies', () => {
    const nodes: OutlineNodeForProgress[] = [
      node({
        nodeId: 'chapter-1',
        title: '服务方案',
        content: '1',
        contentMode: 'ai-generate',
        hiddenFromOutline: false,
      }),
      node({
        nodeId: 'chapter-2',
        title: '未写章节',
        content: '',
        contentMode: 'ai-generate',
        hiddenFromOutline: false,
      }),
    ];
    assert.deepEqual(summarizeGenerationProgress(nodes), { isComplete: false, leafTotal: 2, leafFilled: 1 });
  });
});
