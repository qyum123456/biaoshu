import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import {
  attachKnowledgeImagesToMarkdown,
  collectKnowledgeImagesFromEvidence,
  extractKnowledgeImageRefs,
  isCoverOrFrontMatterTitle,
  isQualificationOrAttachmentChapter,
  isUnresolvedKnowledgeImageSrc,
  parseKnowledgeImageUri,
  placeKnowledgeImagesInMarkdown,
  qualifyKnowledgeImageUri,
  resolveKnowledgeImage,
  resolveKnowledgeImageFile,
  splitGeneratedTextAndKnowledgeImages,
  stripKnowledgeImageMarkdown,
} from './kbImages';

const PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let tempRoot = '';
let imagesDir = '';
const documentId = 'doc-fixture-alpha';

before(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-images-'));
  imagesDir = path.join(tempRoot, 'folders', 'folder-one', 'documents', documentId, 'images');
  fs.mkdirSync(imagesDir, { recursive: true });
  fs.writeFileSync(path.join(imagesDir, 'img-0001.png'), PIXEL_PNG);
  fs.writeFileSync(path.join(imagesDir, 'license-copy.png'), PIXEL_PNG);
});

after(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('parses and qualifies kb-image URIs with a document id', () => {
  const parsed = parseKnowledgeImageUri('kb-image:doc-fixture-alpha/img-0001.png');
  assert.deepEqual(parsed, {
    documentId: 'doc-fixture-alpha',
    fileName: 'img-0001.png',
    alt: '',
    raw: 'kb-image:doc-fixture-alpha/img-0001.png',
  });
  assert.equal(qualifyKnowledgeImageUri('doc-fixture-alpha', 'img-0001.png'), 'kb-image:doc-fixture-alpha/img-0001.png');
  assert.equal(parseKnowledgeImageUri('kb-image:../secret.png'), null);
  assert.equal(parseKnowledgeImageUri('kb-image:doc-x/..\\secret.png'), null);
});

test('resolves kb-image files against the owning document images directory only', () => {
  const context = { knowledgeBaseRoot: tempRoot };
  const resolved = resolveKnowledgeImageFile({
    documentId,
    fileName: 'img-0001.png',
    alt: '',
    raw: 'kb-image:doc-fixture-alpha/img-0001.png',
  }, context);
  assert.equal(resolved, path.join(imagesDir, 'img-0001.png'));

  const otherDoc = resolveKnowledgeImageFile({
    documentId: 'doc-other',
    fileName: 'img-0001.png',
    alt: '',
    raw: 'kb-image:doc-other/img-0001.png',
  }, context);
  assert.equal(otherDoc, null);

  const missing = resolveKnowledgeImageFile({
    documentId,
    fileName: 'no-such.png',
    alt: '',
    raw: 'kb-image:doc-fixture-alpha/no-such.png',
  }, context);
  assert.equal(missing, null);
  assert.equal(isUnresolvedKnowledgeImageSrc('kb-image:doc-fixture-alpha/no-such.png', context), true);
  assert.ok(resolveKnowledgeImage({
    documentId,
    fileName: 'img-0001.png',
    alt: '结构示意',
    raw: '',
  }, context));
});

test('collects only images from the retrieved evidence items, not the whole folder', () => {
  const context = { knowledgeBaseRoot: tempRoot };
  const collected = collectKnowledgeImagesFromEvidence({
    items: [{
      id: `${documentId}::item-architecture`,
      title: '系统结构',
      content: '说明。\n\n![结构示意](kb-image:img-0001.png)\n',
    }],
    chapterTitle: '技术方案',
    context,
  });
  assert.equal(collected.length, 1);
  assert.equal(collected[0].fileName, 'img-0001.png');
  assert.equal(collected[0].uri, 'kb-image:doc-fixture-alpha/img-0001.png');

  const ignoredOtherFile = collectKnowledgeImagesFromEvidence({
    items: [{
      id: `${documentId}::item-architecture`,
      title: '系统结构',
      content: '本节引用了结构示意，但没有 markdown 图片。',
    }],
    chapterTitle: '技术方案',
    context,
  });
  assert.equal(ignoredOtherFile.length, 0);
});

test('keeps certificate pages when they appear in retrieved evidence, including technical chapters', () => {
  assert.equal(isQualificationOrAttachmentChapter('其他商务证明材料'), true);
  assert.equal(isQualificationOrAttachmentChapter('资质证明材料'), true);
  assert.equal(isQualificationOrAttachmentChapter('技术方案'), false);

  const context = { knowledgeBaseRoot: tempRoot };
  const technical = collectKnowledgeImagesFromEvidence({
    items: [{
      id: `${documentId}::item-license`,
      title: '营业执照',
      content: '![营业执照](kb-image:license-copy.png)',
    }],
    chapterTitle: '技术方案',
    context,
  });
  assert.equal(technical.length, 1);
  assert.equal(technical[0].fileName, 'license-copy.png');
  assert.equal(technical[0].alt, '营业执照');
});

test('places each image after the related paragraph, not always at the end of the section', () => {
  const context = { knowledgeBaseRoot: tempRoot };
  const images = collectKnowledgeImagesFromEvidence({
    items: [{
      id: `${documentId}::item-architecture`,
      title: '系统构成',
      content: '该部分介绍系统构成。\n\n![结构示意](kb-image:img-0001.png)\n',
    }],
    chapterTitle: '技术方案',
    context,
  });
  assert.equal(images.length, 1);
  const placed = placeKnowledgeImagesInMarkdown(
    '项目概述与验收安排在后文说明。\n\n本节说明系统构成，采用分层部署。\n\n随后安排工期与验收。\n',
    images,
  );
  assert.equal(placed.addedCount, 1);
  const architectureIndex = placed.content.indexOf('kb-image:doc-fixture-alpha/img-0001.png');
  const first = placed.content.indexOf('项目概述与验收安排在后文说明。');
  const related = placed.content.indexOf('本节说明系统构成，采用分层部署。');
  const later = placed.content.indexOf('随后安排工期与验收。');
  assert.ok(architectureIndex > related && related > first && later > architectureIndex);
  assert.doesNotMatch(placed.content, /见图|如下图所示/);
});

test('uses a conservative mid-section fallback when no related paragraph is found', () => {
  const context = { knowledgeBaseRoot: tempRoot };
  const images = collectKnowledgeImagesFromEvidence({
    items: [{
      id: `${documentId}::item-architecture`,
      title: '系统构成',
      content: '![结构示意](kb-image:img-0001.png)',
    }],
    chapterTitle: '技术方案',
    context,
  });
  const placed = placeKnowledgeImagesInMarkdown(
    '第一段只讲工期安排与人员分工。\n\n第二段继续说明验收条件和交付日期。\n',
    images,
  );
  assert.equal(placed.addedCount, 1);
  const imageIndex = placed.content.indexOf('kb-image:doc-fixture-alpha/img-0001.png');
  const first = placed.content.indexOf('第一段只讲工期安排与人员分工。');
  const second = placed.content.indexOf('第二段继续说明验收条件和交付日期。');
  assert.ok(imageIndex > first && second > imageIndex);
});

test('does not duplicate an image the model already placed in the section', () => {
  const context = { knowledgeBaseRoot: tempRoot };
  const images = collectKnowledgeImagesFromEvidence({
    items: [{
      id: `${documentId}::item-architecture`,
      title: '系统构成',
      content: '![结构示意](kb-image:img-0001.png)',
    }],
    chapterTitle: '技术方案',
    context,
  });
  const current = '本节说明系统构成。\n\n![结构示意](kb-image:doc-fixture-alpha/img-0001.png)\n\n随后安排工期。\n';
  const placed = placeKnowledgeImagesInMarkdown(current, images);
  assert.equal(placed.addedCount, 0);
  assert.equal(placed.content.match(/kb-image:doc-fixture-alpha\/img-0001\.png/g)?.length, 1);
});

test('does not treat cover or front-matter titles as image chapters', () => {
  assert.equal(isCoverOrFrontMatterTitle('投标文件封面'), true);
  assert.equal(isCoverOrFrontMatterTitle('技术方案'), false);
});

test('strips leftover kb-image markdown and skips missing files without inventing an image', () => {
  const text = '正文。\n\n![缺失](kb-image:doc-fixture-alpha/missing.png)\n\n继续。';
  assert.equal(stripKnowledgeImageMarkdown(text), '正文。\n\n继续。');
  const refs = extractKnowledgeImageRefs(text);
  assert.equal(refs.length, 1);
  const context = { knowledgeBaseRoot: tempRoot };
  assert.equal(resolveKnowledgeImage(refs[0], context), null);
  const attached = attachKnowledgeImagesToMarkdown('已有正文。', []);
  assert.equal(attached.addedCount, 0);
  assert.equal(attached.content, '已有正文。');
});

test('splits generated text so official compile can keep mid-body image positions', () => {
  const segments = splitGeneratedTextAndKnowledgeImages([
    '系统构成如下。',
    '',
    '![结构示意](kb-image:doc-fixture-alpha/img-0001.png)',
    '',
    '随后说明部署步骤。',
  ].join('\n'));
  assert.equal(segments.length, 3);
  assert.deepEqual(segments[0], { kind: 'text', text: '系统构成如下。' });
  assert.equal(segments[1].kind, 'image');
  if (segments[1].kind === 'image') {
    assert.equal(segments[1].fileName, 'img-0001.png');
    assert.equal(segments[1].documentId, 'doc-fixture-alpha');
  }
  assert.deepEqual(segments[2], { kind: 'text', text: '随后说明部署步骤。' });
});
