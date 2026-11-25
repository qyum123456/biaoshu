import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Document, Packer, Paragraph, Table, TableCell, TableRow } from 'docx';
import AdmZip from 'adm-zip';
import { compileAutoDocxTemplate, inspectDocxTemplate, patchCompiledDocx } from '../bid-document/docxCompiler';
import { mergeOutlineWithSectionContent, resolveGeneratedAllowedTitles } from './outlineContent';
import { isWordPreviewCurrent, loadWordPreview, resolveExportDocument, saveWordPreview } from './wordPreviewStore';

async function officialTemplate(): Promise<Buffer> {
  return Packer.toBuffer(new Document({
    sections: [{
      children: [
        new Paragraph({ text: '投标文件格式' }),
        new Paragraph({ text: '技术方案' }),
        new Paragraph({ text: '' }),
        new Table({ rows: [new TableRow({ children: [
          new TableCell({ children: [new Paragraph('项目名称')] }),
          new TableCell({ children: [new Paragraph('')] }),
        ] })] }),
      ],
    }],
  }));
}

test('merges generated section content into outline items used by the compiler', () => {
  const outline = [
    { id: 's1', title: '技术方案', content: '' },
    { id: 's2', title: '空章节' },
  ];
  const merged = mergeOutlineWithSectionContent(outline, {
    s1: { content: '已生成的技术方案正文' },
  }) as Array<{ id: string; content?: string }>;
  assert.equal(merged[0].content, '已生成的技术方案正文');
  assert.equal(merged[1].content, undefined);
  assert.equal(resolveGeneratedAllowedTitles(new Set()), undefined);
  assert.equal(resolveGeneratedAllowedTitles(['技术方案'])?.has('技术方案'), true);
});

test('preview compile+store, patch/save, and export uses the saved preview', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'yb-word-preview-'));
  try {
    const source = await officialTemplate();
    const compiled = compileAutoDocxTemplate(source, [
      { id: 's1', title: '技术方案', content: '正文第一节内容。' },
    ], {
      fixedFieldValues: { 项目名称: '样机配套硬件采购' },
    });
    assert.equal(compiled.scopeFound, true);
    assert.ok((compiled.filledCount || 0) >= 1);
    assert.ok((compiled.filledFixedCount || 0) >= 1);

    const filename = '样机采购-投标文件.docx';
    const meta = await saveWordPreview(9001, compiled.buffer, {
      filename,
      hasEdits: false,
      filledCount: compiled.filledCount,
      filledFixedCount: compiled.filledFixedCount || 0,
      warnings: ['仍有栏位需手工补全'],
      usedOfficialTemplate: true,
      sourceFingerprint: 'revision-a',
    }, dataDir);
    assert.equal(meta.hasEdits, false);
    const loaded = await loadWordPreview(9001, dataDir);
    assert.ok(loaded);
    assert.equal(loaded?.meta.filename, filename);
    assert.equal(isWordPreviewCurrent(loaded, 'revision-a'), true);
    assert.equal(isWordPreviewCurrent(loaded, 'revision-b'), false);
    assert.match(new AdmZip(loaded!.buffer).getEntry('word/document.xml')!.getData().toString('utf8'), /正文第一节内容/);

    const inspection = inspectDocxTemplate(loaded!.buffer);
    const blankOrFilled = inspection.anchors.find((anchor) => anchor.id.startsWith('tbl:') && anchor.text.includes('样机配套硬件采购'));
    assert.ok(blankOrFilled, 'compiled preview should contain the filled project name cell');
    const patched = patchCompiledDocx(loaded!.buffer, [{
      anchor: { ...blankOrFilled!, mode: 'replace' },
      value: '用户手工修改后的项目名称',
    }]);
    const saved = await saveWordPreview(9001, patched, {
      ...loaded!.meta,
      hasEdits: true,
      savedAt: new Date().toISOString(),
    }, dataDir);
    assert.equal(saved.hasEdits, true);

    const reloaded = await loadWordPreview(9001, dataDir);
    const xml = new AdmZip(reloaded!.buffer).getEntry('word/document.xml')!.getData().toString('utf8');
    assert.match(xml, /用户手工修改后的项目名称/);
    assert.doesNotMatch(xml, /样机配套硬件采购/);

    const exported = resolveExportDocument(reloaded, {
      buffer: compiled.buffer,
      filename: 'should-not-be-used.docx',
    });
    assert.equal(exported.usedSavedPreview, true);
    assert.equal(exported.filename, filename);
    assert.equal(exported.buffer.compare(reloaded!.buffer), 0);
    assert.equal(isWordPreviewCurrent(reloaded, 'revision-b'), false);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('an empty allow-list no longer drops generated chapters during compile', async () => {
  const source = await officialTemplate();
  const outline = [{ id: 's1', title: '技术方案', content: '检索到的章节正文' }];
  const blocked = compileAutoDocxTemplate(source, outline, { allowedTitles: new Set() });
  assert.equal(blocked.filledCount, 0);
  const allowed = compileAutoDocxTemplate(source, outline, { allowedTitles: resolveGeneratedAllowedTitles(new Set()) });
  assert.equal(allowed.filledCount, 1);
  const xml = new AdmZip(allowed.buffer).getEntry('word/document.xml')!.getData().toString('utf8');
  assert.match(xml, /检索到的章节正文/);
});
