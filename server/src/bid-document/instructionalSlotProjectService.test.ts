import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Document, Packer, Paragraph, Table, TableCell, TableRow } from 'docx';
import AdmZip from 'adm-zip';
import { compileAutoDocxTemplate } from './docxCompiler';
import { collectOfficialSlots } from './instructionalSlots';
import { fillInstructionalSlots } from './instructionalSlotAgent';
import {
  buildInstructionalSlotContext,
  fillInstructionalSlotsForGeneratedContent,
  loadSavedInstructionalFills,
  mergeInstructionalArtifacts,
} from './instructionalSlotProjectService';
import type { InstructionalSlotFillResult } from './instructionalSlotAgent';

function cell(text: string): TableCell {
  return new TableCell({ children: [new Paragraph(text)] });
}

function row(values: string[]): TableRow {
  return new TableRow({ children: values.map(cell) });
}

function getDocumentXml(buffer: Buffer): string {
  return new AdmZip(buffer).getEntry('word/document.xml')!.getData().toString('utf8');
}

async function formatWithInstructionalSlots(): Promise<Buffer> {
  return Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '第六章 招标要求' }),
      new Paragraph({ text: '第七章 投标文件格式' }),
      new Paragraph({ text: '投标人名称：' }),
      new Paragraph({ text: '××××' }),
      new Paragraph({ text: '此处应该写价格' }),
      new Paragraph({ text: '偏离情况：按招标要求填写偏离' }),
      new Paragraph({ text: '开标一览表' }),
      new Table({ rows: [
        row(['项目名称', '报价']),
        row(['', '']),
      ] }),
      new Paragraph({ text: '第八章 附件' }),
      new Paragraph({ text: '附件说明不应进入套版，也不应交给模型。' }),
    ] }],
  }));
}

function emptyCollected(): InstructionalSlotFillResult['collected'] {
  return { slots: [], blankCount: 0, instructionalCount: 2, judgementTableCellCount: 1 };
}

test('mergeInstructionalArtifacts keeps other section fills and replaces only the given anchors', () => {
  const previous = {
    updatedAt: '2020-01-01T00:00:00.000Z',
    fills: [
      { anchorId: 'p:letter', value: '原信函内容' },
      { anchorId: 'p:price', value: '旧价格' },
    ],
    grounded: [
      { anchorId: 'p:letter', value: '原信函内容', status: 'filled' as const },
      { anchorId: 'p:price', value: '旧价格', status: 'filled' as const },
    ],
    skippedBlankCount: 1,
    agentInvoked: true,
    instructionalCount: 2,
    judgementTableCellCount: 0,
  };
  const next: InstructionalSlotFillResult = {
    ok: true,
    collected: emptyCollected(),
    fills: [{ anchorId: 'p:price', value: '128000元' }],
    grounded: [{ anchorId: 'p:price', value: '128000元', status: 'filled' }],
    skippedBlankCount: 3,
    agentInvoked: true,
  };
  const merged = mergeInstructionalArtifacts(previous, next, { replaceAnchorIds: ['p:price'] });
  assert.equal(merged.fills.find((item) => item.anchorId === 'p:letter')?.value, '原信函内容');
  assert.equal(merged.fills.find((item) => item.anchorId === 'p:price')?.value, '128000元');
  assert.equal(merged.grounded.find((item) => item.anchorId === 'p:letter')?.value, '原信函内容');
  assert.equal(merged.agentInvoked, true);
});

test('buildInstructionalSlotContext prefers generated section bodies over outline placeholders', () => {
  const context = buildInstructionalSlotContext({
    tenderMarkdown: '最高限价为128000元',
    outline: [{ id: 's1', title: '投标函', content: '目录占位' }],
    sections: { s1: { content: '我方投标总价待补充，质保三年。' } },
  });
  assert.match(String(context.sectionMarkdown), /我方投标总价待补充，质保三年/);
  assert.doesNotMatch(String(context.sectionMarkdown), /目录占位/);
  assert.match(String(context.tenderMarkdown), /128000元/);
});

test('fillInstructionalSlots onlyAnchorIds judges just the requested instructional slots', async () => {
  const source = await formatWithInstructionalSlots();
  const collected = collectOfficialSlots(source);
  const price = collected.slots.find((slot) => slot.text === '此处应该写价格');
  const deviation = collected.slots.find((slot) => /偏离/.test(slot.text));
  assert.ok(price && deviation);
  let invoked = 0;
  const result = await fillInstructionalSlots({
    source,
    collected,
    onlyAnchorIds: [price.anchorId],
    context: { tenderMarkdown: '本项目最高限价为128000元。' },
    isModelConfigured: () => true,
    runAgent: async (input) => {
      invoked += 1;
      assert.deepEqual(input.slots.map((slot) => slot.anchorId), [price.anchorId]);
      return [
        { anchorId: price.anchorId, value: '128000元', evidence: '本项目最高限价为128000元', status: 'filled' },
        { anchorId: deviation.anchorId, value: '无偏离', evidence: '本项目最高限价为128000元', status: 'filled' },
      ];
    },
  });
  assert.equal(invoked, 1);
  assert.equal(result.fills.some((item) => item.anchorId === price.anchorId && item.value === '128000元'), true);
  assert.equal(result.fills.some((item) => item.anchorId === deviation.anchorId), false);
});

test('section-writing fill path persists grounded official fills and leaves ungrounded facts as 待补充', async () => {
  const source = await formatWithInstructionalSlots();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openbidkit-instructional-'));
  const corpus = '招标文件规定本项目最高限价为128000元。偏离表应对照技术要求填写。';
  const outcome = await fillInstructionalSlotsForGeneratedContent({
    projectId: 91001,
    sourceFile: source,
    dataDir,
    context: buildInstructionalSlotContext({
      tenderMarkdown: corpus,
      outline: [{ id: 's1', title: '开标一览表', content: '' }],
      sections: { s1: { content: '开标一览表按招标文件最高限价填写。' } },
    }),
    isModelConfigured: () => true,
    runAgent: async (input) => {
      const price = input.slots.find((slot) => slot.text === '此处应该写价格');
      const deviation = input.slots.find((slot) => /偏离/.test(slot.text));
      const quoteCell = input.slots.find((slot) => slot.header === '报价');
      assert.ok(price && deviation && quoteCell);
      return [
        { anchorId: price.anchorId, value: '128000元', evidence: '本项目最高限价为128000元', status: 'filled' },
        { anchorId: deviation.anchorId, value: '无偏离', evidence: '', status: 'filled' },
        { anchorId: quoteCell.anchorId, value: '999999元', evidence: '报价999999元', status: 'filled' },
      ];
    },
  });
  assert.equal(outcome.skipped, false);
  assert.ok(outcome.result);
  assert.ok(outcome.result.fills.some((item) => item.value === '128000元'));
  assert.equal(outcome.result.fills.some((item) => item.value === '999999元' || item.value === '无偏离'), false);
  assert.ok(outcome.result.grounded.some((item) => item.status === 'insufficient_evidence' && item.value === '待补充'));

  const saved = await loadSavedInstructionalFills(91001, dataDir);
  assert.ok(saved.some((item) => item.value === '128000元'));
  const compiled = compileAutoDocxTemplate(source, [], {
    fixedFieldValues: { 投标人名称: '某某科技有限公司' },
    instructionalFills: saved,
  });
  const xml = getDocumentXml(compiled.buffer);
  assert.match(xml, /128000元/);
  assert.match(xml, /某某科技有限公司/);
  assert.doesNotMatch(xml, /999999元/);
  assert.doesNotMatch(xml, /无偏离/);
});

test('section-writing fill path skips when the official format source is missing', async () => {
  const outcome = await fillInstructionalSlotsForGeneratedContent({
    projectId: 91002,
    sourceFile: undefined,
    isModelConfigured: () => true,
    runAgent: async () => {
      throw new Error('should not call agent');
    },
  });
  assert.equal(outcome.skipped, true);
  assert.equal(outcome.reason, 'FORMAT_SOURCE_MISSING');
  assert.equal(outcome.result, undefined);
});
