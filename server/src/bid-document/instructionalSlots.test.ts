import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Document, Packer, Paragraph, Table, TableCell, TableRow } from 'docx';
import AdmZip from 'adm-zip';
import { compileAutoDocxTemplate, inspectDocxTemplate } from './docxCompiler';
import { collectOfficialSlots, groundAgentSlotFill } from './instructionalSlots';
import {
  AGENT_MODEL_UNCONFIGURED_MESSAGE,
  InstructionalSlotAgentError,
  fillInstructionalSlots,
} from './instructionalSlotAgent';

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

test('collectOfficialSlots sends only instructional and judgement cells to the agent', async () => {
  const source = await formatWithInstructionalSlots();
  const collected = collectOfficialSlots(source);
  assert.equal(collected.scope?.endReason, 'next-same-level-heading');
  const eligible = collected.slots.filter((slot) => slot.agentEligible);
  const texts = eligible.map((slot) => slot.text);
  assert.ok(eligible.some((slot) => slot.text === '此处应该写价格'));
  assert.ok(eligible.some((slot) => slot.text === '偏离情况：按招标要求填写偏离'));
  assert.ok(eligible.some((slot) => slot.header === '报价' && slot.kind === 'blank'));
  assert.equal(eligible.some((slot) => slot.text === '××××'), false);
  assert.equal(texts.includes('附件说明不应进入套版，也不应交给模型。'), false);
  assert.ok(collected.blankCount >= 1);
});

test('fillInstructionalSlots does not invoke the agent for blank official slots', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '投标人名称：' }),
      new Paragraph({ text: '××××' }),
      new Paragraph({ text: '（填写项目名称）' }),
    ] }],
  }));
  let invoked = 0;
  const result = await fillInstructionalSlots({
    source,
    isModelConfigured: () => true,
    runAgent: async (input) => {
      invoked += 1;
      assert.equal(input.slots.length, 0);
      return [{ anchorId: 'p:2', value: '不该出现的编造名称', evidence: '无' }];
    },
  });
  assert.equal(invoked, 0);
  assert.equal(result.agentInvoked, false);
  assert.deepEqual(result.fills, []);
  assert.ok(result.skippedBlankCount >= 1);
});

test('agent fills land in the official format compile without inventing ungrounded facts', async () => {
  const source = await formatWithInstructionalSlots();
  const corpus = '招标文件规定本项目最高限价为128000元。偏离表应对照技术要求填写。';
  const result = await fillInstructionalSlots({
    source,
    context: { tenderMarkdown: corpus },
    isModelConfigured: () => true,
    runAgent: async (input) => {
      assert.ok(input.slots.every((slot) => slot.agentEligible));
      assert.equal(input.slots.some((slot) => slot.text === '××××'), false);
      const price = input.slots.find((slot) => slot.text === '此处应该写价格');
      const deviation = input.slots.find((slot) => /偏离/.test(slot.text));
      const quoteCell = input.slots.find((slot) => slot.header === '报价');
      assert.ok(price && deviation && quoteCell);
      return [
        { anchorId: price.anchorId, value: '128000元', evidence: '本项目最高限价为128000元', status: 'filled' },
        { anchorId: deviation.anchorId, value: '无偏离', evidence: '', status: 'filled' },
        { anchorId: quoteCell.anchorId, value: '999999元', evidence: '报价999999元', status: 'filled' },
        { anchorId: 'p:999', value: '不在范围内', evidence: '本项目最高限价为128000元', status: 'filled' },
      ];
    },
  });
  assert.equal(result.agentInvoked, true);
  const priceFill = result.grounded.find((item) => item.value === '128000元');
  assert.ok(priceFill);
  assert.equal(priceFill.status, 'filled');
  assert.ok(result.grounded.some((item) => item.status === 'insufficient_evidence' && item.value === '待补充'));
  assert.equal(result.fills.some((item) => item.value === '999999元' || item.value === '无偏离' || item.value === '不在范围内'), false);

  const compiled = compileAutoDocxTemplate(source, [], {
    fixedFieldValues: { 投标人名称: '某某科技有限公司' },
    instructionalFills: result.fills,
  });
  const xml = getDocumentXml(compiled.buffer);
  assert.match(xml, /128000元/);
  assert.match(xml, /某某科技有限公司/);
  assert.doesNotMatch(xml, /999999元/);
  assert.doesNotMatch(xml, /无偏离/);
  assert.doesNotMatch(xml, /不在范围内/);
  assert.doesNotMatch(xml, /附件说明不应进入套版/);
});

test('grounding rejects invented legal-person and account facts', () => {
  const corpus = '招标人：某部。代理机构：东风国际招标有限公司。';
  const ungrounded = groundAgentSlotFill({
    anchorId: 'p:3',
    value: '法定代表人：张三；开户行：虚构银行',
    evidence: '招标人：某部。',
    status: 'filled',
  }, corpus);
  assert.equal(ungrounded.status, 'insufficient_evidence');
  assert.equal(ungrounded.value, '待补充');
});

test('fails clearly when the Pi Agent text model is not configured', async () => {
  const source = await formatWithInstructionalSlots();
  await assert.rejects(
    () => fillInstructionalSlots({
      source,
      isModelConfigured: () => false,
      runAgent: async () => {
        throw new Error('should not call agent');
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof InstructionalSlotAgentError);
      assert.equal(error.code, 'AGENT_MODEL_UNCONFIGURED');
      assert.equal(error.message, AGENT_MODEL_UNCONFIGURED_MESSAGE);
      return true;
    },
  );
});

test('compiler ignores agent values that target blank official slots', async () => {
  const source = await formatWithInstructionalSlots();
  const inspection = inspectDocxTemplate(source);
  const blank = inspection.anchors.find((anchor) => anchor.text === '××××');
  assert.ok(blank);
  const compiled = compileAutoDocxTemplate(source, [], {
    instructionalFills: [{ anchorId: blank.id, value: '编造的投标人' }],
  });
  const xml = getDocumentXml(compiled.buffer);
  assert.doesNotMatch(xml, /编造的投标人/);
});
