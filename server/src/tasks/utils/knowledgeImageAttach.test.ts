import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { attachRetrievedKnowledgeImagesToSection, isKnowledgeImageEligibleSection } from './knowledgeImageAttach';

const PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let tempRoot = '';
const documentId = 'doc-attach-1';

before(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-attach-'));
  const imagesDir = path.join(tempRoot, 'folders', 'folder-one', 'documents', documentId, 'images');
  fs.mkdirSync(imagesDir, { recursive: true });
  fs.writeFileSync(path.join(imagesDir, 'architecture.png'), PIXEL_PNG);
  fs.writeFileSync(path.join(imagesDir, 'license.png'), PIXEL_PNG);
});

after(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('allows required-prose and expandable technical chapters, not fill-only or short fields', () => {
  assert.equal(isKnowledgeImageEligibleSection({ title: '技术方案', contentMode: 'ai-generate' }), true);
  assert.equal(isKnowledgeImageEligibleSection({ title: '点对点响应', contentMode: 'point-to-point' }), true);
  assert.equal(isKnowledgeImageEligibleSection({ title: '开标一览表', contentMode: 'template-fill', templateFillKind: 'table' }), false);
  assert.equal(isKnowledgeImageEligibleSection({ title: '投标人名称', contentMode: 'template-fill', templateFillKind: 'field' }), false);
  assert.equal(isKnowledgeImageEligibleSection({ title: '投标文件封面', contentMode: 'ai-generate' }), false);
  assert.equal(isKnowledgeImageEligibleSection({ title: '资质证明材料', contentMode: 'ai-generate' }), true);
  assert.equal(isKnowledgeImageEligibleSection({ title: '资格证明文件', templateFillKind: 'attachment' }), true);
  assert.equal(isKnowledgeImageEligibleSection({ title: '营业执照', contentMode: 'template-fill', templateFillKind: 'field' }), false);
});

test('attaches only retrieved evidence images to eligible section markdown', () => {
  const result = attachRetrievedKnowledgeImagesToSection({
    item: { title: '技术方案', contentMode: 'ai-generate' },
    content: '本节说明系统构成。\n\n随后安排工期与验收。',
    usedItems: [{
      id: `${documentId}::item-arch`,
      title: '系统构成',
      content: '![结构示意](kb-image:architecture.png)\n还有一张未引用的执照不应被整目录倒入。',
    }],
    context: { knowledgeBaseRoot: tempRoot },
  });
  assert.equal(result.addedCount, 1);
  assert.match(result.content, /本节说明系统构成。/);
  assert.match(result.content, /!\[结构示意\]\(kb-image:doc-attach-1\/architecture\.png\)/);
  assert.doesNotMatch(result.content, /license\.png/);
  const imageIndex = result.content.indexOf('kb-image:doc-attach-1/architecture.png');
  assert.ok(imageIndex > result.content.indexOf('本节说明系统构成。'));
  assert.ok(result.content.indexOf('随后安排工期与验收。') > imageIndex);
});

test('does not insert images into fill-only sections even if evidence has pictures', () => {
  const result = attachRetrievedKnowledgeImagesToSection({
    item: { title: '开标一览表', contentMode: 'template-fill', templateFillKind: 'table' },
    content: '| 项目 | 报价 |\n| --- | --- |\n| A | 1 |',
    usedItems: [{
      id: `${documentId}::item-arch`,
      content: '![结构示意](kb-image:architecture.png)',
    }],
    context: { knowledgeBaseRoot: tempRoot },
  });
  assert.equal(result.addedCount, 0);
  assert.doesNotMatch(result.content, /kb-image:/);
});

test('skips missing files and does not invent an image', () => {
  const result = attachRetrievedKnowledgeImagesToSection({
    item: { title: '技术方案', contentMode: 'ai-generate' },
    content: '正文。',
    usedItems: [{
      id: `${documentId}::item-missing`,
      content: '![不存在](kb-image:missing.png)',
    }],
    context: { knowledgeBaseRoot: tempRoot },
  });
  assert.equal(result.addedCount, 0);
  assert.equal(result.content, '正文。');
});

test('inserts retrieved certificate pages into a technical or attachments chapter', () => {
  const technical = attachRetrievedKnowledgeImagesToSection({
    item: { title: '投标人资格', contentMode: 'ai-generate' },
    content: '投标人具有有效营业执照，并按要求提供授权委托。\n\n其他商务安排见后文。',
    usedItems: [{
      id: `${documentId}::item-license`,
      title: '营业执照',
      content: '![营业执照](kb-image:license.png)',
    }],
    context: { knowledgeBaseRoot: tempRoot },
  });
  assert.equal(technical.addedCount, 1);
  const imageIndex = technical.content.indexOf('kb-image:doc-attach-1/license.png');
  assert.ok(imageIndex > technical.content.indexOf('投标人具有有效营业执照'));
  assert.ok(technical.content.indexOf('其他商务安排见后文。') > imageIndex);

  const attachments = attachRetrievedKnowledgeImagesToSection({
    item: { title: '资质证明材料', templateFillKind: 'attachment' },
    content: '本章提供营业执照等资格证明。',
    usedItems: [{
      id: `${documentId}::item-license`,
      title: '营业执照',
      content: '![营业执照](kb-image:license.png)',
    }],
    context: { knowledgeBaseRoot: tempRoot },
  });
  assert.equal(attachments.addedCount, 1);
  assert.match(attachments.content, /kb-image:doc-attach-1\/license\.png/);
});

test('does not duplicate a knowledge image already present in the generated section', () => {
  const result = attachRetrievedKnowledgeImagesToSection({
    item: { title: '技术方案', contentMode: 'ai-generate' },
    content: '本节说明系统构成。\n\n![结构示意](kb-image:doc-attach-1/architecture.png)\n',
    usedItems: [{
      id: `${documentId}::item-arch`,
      title: '系统构成',
      content: '![结构示意](kb-image:architecture.png)',
    }],
    context: { knowledgeBaseRoot: tempRoot },
  });
  assert.equal(result.addedCount, 0);
  assert.equal(result.content.match(/architecture\.png/g)?.length, 1);
});
