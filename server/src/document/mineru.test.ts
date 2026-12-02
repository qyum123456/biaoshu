import assert from 'node:assert/strict';
import { test } from 'node:test';
import AdmZip from 'adm-zip';
import { packageFromMineruZip } from './mineru';

function makeZip(files: Record<string, string | Buffer>): Buffer {
  const zip = new AdmZip();
  for (const [name, body] of Object.entries(files)) {
    zip.addFile(name, Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'));
  }
  return zip.toBuffer();
}

test('packageFromMineruZip keeps full.md and images, and no longer drops layout JSON', () => {
  const packaged = packageFromMineruZip(makeZip({
    'auto/full.md': '![图](images/pic.png)\n\n正文',
    'auto/images/pic.png': Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    'auto/foo_content_list.json': JSON.stringify([
      { type: 'title', text: '投标文件格式', page_idx: 2, bbox: [1, 2, 3, 4], text_level: 1 },
    ]),
    'auto/foo_layout.json': JSON.stringify({ pdf_info: [{ page_idx: 0, para_blocks: [{ type: 'text', text: '版面', bbox: [0, 0, 10, 10] }] }] }),
  }));
  assert.match(packaged.markdown, /kb-image:pic.png/);
  assert.equal(packaged.images.length, 1);
  assert.equal(packaged.images[0].name, 'pic.png');
  assert.equal(packaged.contentListFiles.length, 1);
  assert.equal(packaged.layoutFiles.length, 1);
  assert.equal((packaged.contentListFiles[0].json as any[])[0].text, '投标文件格式');
});

test('packageFromMineruZip still works when the zip only has full.md', () => {
  const packaged = packageFromMineruZip(makeZip({ 'full.md': '# 标题\n只是正文' }));
  assert.equal(packaged.markdown, '# 标题\n只是正文');
  assert.deepEqual(packaged.images, []);
  assert.deepEqual(packaged.layoutFiles, []);
  assert.deepEqual(packaged.contentListFiles, []);
});
