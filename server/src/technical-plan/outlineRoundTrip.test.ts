import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryStore } from './testSupport/memoryStore';
import { buildOutlineFromFixedFormatHint } from '../tasks/utils/outlineFormatLock';

function structure(items: any[]): any[] {
  return items.map(item => ({
    id: item.id, title: item.title, hidden: item.hiddenFromOutline === true,
    children: structure(item.children || []),
  }));
}

test('填写类型及原稿编号经过保存读取后仍保留', async () => {
  const node = { id: 'form-a', title: '投标函', contentMode: 'template-fill', templateFillKind: 'form', numberParts: [8, 1], sourceNumber: '一、', sourceTemplate: { kind: 'extracted-markdown' as const, body: '原稿承诺。名称：____' } };
  const saved = await memoryStore().updateTechnicalPlan(1, { outlineData: { outline: [node] } });
  const actual = saved.outlineData!.outline[0];
  assert.equal(actual.templateFillKind, node.templateFillKind);
  assert.deepEqual(actual.numberParts, node.numberParts);
  assert.equal(actual.sourceNumber, node.sourceNumber);
  assert.deepEqual(actual.sourceTemplate, node.sourceTemplate);
});

test('generated official tables keep their visibility and structure through repeated save/load', async () => {
  const generated = buildOutlineFromFixedFormatHint({
    documentParts: [{
      order: 1, title: '商务文件', kind: 'business', requiredness: 'required', instructions: '',
      fields: [{ name: '投标人名称', dataType: 'company', requiredness: 'required', instruction: '', evidence: [] }],
      tables: [{ title: '分项报价表', columns: ['名称'], rowRequirement: '', requiredness: 'required', evidence: [] }],
      nodes: [],
    }],
    attachments: [], globalRequirements: [], unresolvedItems: [],
  });
  const store = memoryStore();
  let outlineData: any = generated;
  for (let round = 0; round < 3; round++) {
    const saved = await store.updateTechnicalPlan(1, { outlineData });
    outlineData = saved.outlineData;
    assert.deepEqual(structure(outlineData.outline), structure(generated.outline));
    const reloaded = await store.loadTechnicalPlan(1);
    assert.deepEqual(structure(reloaded.outlineData!.outline), structure(generated.outline));
  }
});

test('explicitly visible nested headings are not reclassified by their title on load', async () => {
  const outlineData = { outline: [{
    id: 'format-part-1', title: '技术文件', hiddenFromOutline: false, children: [{
      id: 'format-part-1-node-1', title: '技术文件', contentMode: 'ai-generate', hiddenFromOutline: false,
    }],
  }] };
  const saved = await memoryStore().updateTechnicalPlan(1, { outlineData });
  assert.deepEqual(structure(saved.outlineData!.outline), structure(outlineData.outline));
});
