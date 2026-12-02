import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import AdmZip from 'adm-zip';
import { Document, Packer, Paragraph } from 'docx';
import {
  compileAnchoredDocx,
  compileAutoDocxTemplate,
  inspectDocxTemplate,
} from './docxCompiler';
import {
  officialFillImagesFromResolved,
  listDocxMediaNames,
} from './officialKnowledgeImages';
import {
  resolveKnowledgeImage,
  resolveKnowledgeImagesFromContent,
  qualifyKnowledgeImageUri,
} from '../export/kbImages';

const PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const documentId = 'doc-official-1';
const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'kb-original-images');

let tempRoot = '';

before(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-official-'));
  const imagesDir = path.join(tempRoot, 'folders', 'folder-one', 'documents', documentId, 'images');
  fs.mkdirSync(imagesDir, { recursive: true });
  fs.writeFileSync(path.join(imagesDir, 'architecture.png'), PIXEL_PNG);
  if (fs.existsSync(fixtureDir)) {
    const copied = path.join(tempRoot, 'folders', 'folder-one', 'documents', 'doc-fixture-selected', 'images');
    fs.mkdirSync(copied, { recursive: true });
    for (const name of fs.readdirSync(fixtureDir)) {
      const source = path.join(fixtureDir, name);
      if (fs.statSync(source).isFile()) fs.copyFileSync(source, path.join(copied, name));
    }
  }
});

after(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

async function officialSourceDocx(): Promise<Buffer> {
  return Packer.toBuffer(new Document({
    sections: [{
      children: [
        new Paragraph('投标文件格式'),
        new Paragraph('技术方案'),
        new Paragraph(''),
        new Paragraph('投标人名称'),
        new Paragraph(''),
      ],
    }],
  }));
}

test('compileAnchoredDocx embeds retrieved knowledge images into word/media and the body', async () => {
  const source = await officialSourceDocx();
  const inspection = inspectDocxTemplate(source);
  const heading = inspection.anchors.find((anchor) => anchor.kind === 'paragraph' && anchor.text.includes('技术方案'));
  assert.ok(heading);
  const resolved = resolveKnowledgeImage(
    { documentId, fileName: 'architecture.png', alt: '结构示意', raw: qualifyKnowledgeImageUri(documentId, 'architecture.png') },
    { knowledgeBaseRoot: tempRoot },
  );
  assert.ok(resolved);
  const buffer = compileAnchoredDocx(source, [{
    anchor: { ...heading!, mode: 'after' },
    value: '本节说明系统构成。',
    images: officialFillImagesFromResolved([resolved!]),
  }]);
  const media = listDocxMediaNames(buffer);
  assert.ok(media.some((name) => name.startsWith('word/media/')), media.join(','));
  const zip = new AdmZip(buffer);
  const xml = zip.getEntry('word/document.xml')?.getData().toString('utf8') || '';
  assert.match(xml, /w:drawing/);
  assert.match(xml, /a:blip/);
  assert.match(xml, /本节说明系统构成。/);
  assert.match(xml, /结构示意/);
  const rels = zip.getEntry('word/_rels/document.xml.rels')?.getData().toString('utf8') || '';
  assert.match(rels, /relationships\/image/);
});

test('official compile leaves leftover missing kb-image refs out of the package and does not invent a picture', async () => {
  const source = await officialSourceDocx();
  const inspection = inspectDocxTemplate(source);
  const heading = inspection.anchors.find((anchor) => anchor.kind === 'paragraph' && anchor.text.includes('技术方案'));
  assert.ok(heading);
  const content = '本节说明系统构成。\n\n![不存在](kb-image:doc-official-1/missing.png)\n';
  const resolved = resolveKnowledgeImagesFromContent(content, { knowledgeBaseRoot: tempRoot });
  assert.equal(resolved.length, 0);
  const result = compileAutoDocxTemplate(source, [{
    title: '技术方案',
    content,
    contentMode: 'ai-generate',
  }], { knowledgeImageContext: { knowledgeBaseRoot: tempRoot } });
  assert.equal(result.scopeFound, true);
  const media = listDocxMediaNames(result.buffer);
  assert.equal(media.length, 0);
  const xml = new AdmZip(result.buffer).getEntry('word/document.xml')?.getData().toString('utf8') || '';
  assert.doesNotMatch(xml, /w:drawing/);
  assert.doesNotMatch(xml, /kb-image:/);
  assert.match(xml, /本节说明系统构成。/);
});

test('compileAutoDocxTemplate embeds resolved section images after the matched heading and strips the markdown', async () => {
  const source = await officialSourceDocx();
  const content = [
    '本节说明系统构成。',
    '',
    `![结构示意](${qualifyKnowledgeImageUri(documentId, 'architecture.png')})`,
    '',
  ].join('\n');
  const result = compileAutoDocxTemplate(source, [{
    title: '技术方案',
    content,
    contentMode: 'ai-generate',
  }], { knowledgeImageContext: { knowledgeBaseRoot: tempRoot } });
  assert.equal(result.scopeFound, true);
  assert.ok(result.filledCount >= 1);
  const media = listDocxMediaNames(result.buffer);
  assert.ok(media.some((name) => name.startsWith('word/media/')));
  const xml = new AdmZip(result.buffer).getEntry('word/document.xml')?.getData().toString('utf8') || '';
  assert.match(xml, /w:drawing/);
  assert.doesNotMatch(xml, /kb-image:/);
  assert.match(xml, /本节说明系统构成。/);
});

test('does not embed knowledge images into a short official field', async () => {
  const source = await officialSourceDocx();
  const result = compileAutoDocxTemplate(source, [{
    title: '投标人名称',
    content: `某某科技有限公司\n\n![结构示意](${qualifyKnowledgeImageUri(documentId, 'architecture.png')})`,
    contentMode: 'template-fill',
    templateFillKind: 'field',
  }], { knowledgeImageContext: { knowledgeBaseRoot: tempRoot } });
  const media = listDocxMediaNames(result.buffer);
  const xml = new AdmZip(result.buffer).getEntry('word/document.xml')?.getData().toString('utf8') || '';
  assert.equal(media.length, 0, media.join(','));
  assert.doesNotMatch(xml, /w:drawing/);
});

test('fixture copies of selected-document images compile into an official-style docx when present', async () => {
  const selectedId = 'doc-fixture-selected';
  const imagesDir = path.join(tempRoot, 'folders', 'folder-one', 'documents', selectedId, 'images');
  if (!fs.existsSync(imagesDir) || !fs.readdirSync(imagesDir).length) {
    return;
  }
  const fileName = fs.readdirSync(imagesDir).find((name) => /\.(png|jpe?g)$/i.test(name));
  assert.ok(fileName);
  const source = await officialSourceDocx();
  const content = `边缘计算节点采用一体化结构。\n\n![结构设计示意](${qualifyKnowledgeImageUri(selectedId, fileName!)})\n`;
  const result = compileAutoDocxTemplate(source, [{
    title: '技术方案',
    content,
    contentMode: 'ai-generate',
  }], { knowledgeImageContext: { knowledgeBaseRoot: tempRoot } });
  assert.equal(result.scopeFound, true);
  const media = listDocxMediaNames(result.buffer);
  assert.ok(media.length >= 1, media.join(','));
  const zip = new AdmZip(result.buffer);
  const xml = zip.getEntry('word/document.xml')?.getData().toString('utf8') || '';
  assert.match(xml, /w:drawing/);
  const mediaEntry = zip.getEntries().find((entry) => entry.entryName.replace(/\\/g, '/').startsWith('word/media/'));
  assert.ok(mediaEntry);
  assert.ok(mediaEntry!.getData().length > 0);
  const original = fs.readFileSync(path.join(imagesDir, fileName!));
  assert.equal(mediaEntry!.getData().equals(original), true);
});

test('official compile keeps a mid-body knowledge image between the surrounding paragraphs', async () => {
  const source = await officialSourceDocx();
  const content = [
    '系统构成如下，采用分层架构。',
    '',
    `![结构示意](${qualifyKnowledgeImageUri(documentId, 'architecture.png')})`,
    '',
    '部署步骤在完成结构设计后实施。',
  ].join('\n');
  const result = compileAutoDocxTemplate(source, [{
    title: '技术方案',
    content,
    contentMode: 'ai-generate',
  }], { knowledgeImageContext: { knowledgeBaseRoot: tempRoot } });
  assert.equal(result.scopeFound, true);
  const xml = new AdmZip(result.buffer).getEntry('word/document.xml')?.getData().toString('utf8') || '';
  assert.doesNotMatch(xml, /kb-image:/);
  const first = xml.indexOf('系统构成如下');
  const drawing = xml.indexOf('w:drawing');
  const later = xml.indexOf('部署步骤在完成结构设计后实施');
  assert.ok(first >= 0 && drawing >= 0 && later >= 0, xml.slice(0, 500));
  assert.ok(first < drawing && drawing < later);
});
