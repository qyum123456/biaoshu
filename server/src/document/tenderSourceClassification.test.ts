import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyTenderSourceFile,
  combineTenderSourceMarkdown,
  isOfficialFormatTemplateCandidate,
  orderSourcesForBidAnalysisTask,
} from './tenderSourceClassification.ts';

test('standalone technical requirement file is recognized without hardcoded names', () => {
  const role = classifyTenderSourceFile({
    fileName: '附件-设备技术参数汇编.docx',
    markdown: '# 技术参数\n\n1. 系统应满足以下技术要求。\n2. 规格要求见下表。',
  });
  assert.equal(role, 'technical_requirement');
  assert.equal(isOfficialFormatTemplateCandidate({
    fileName: '附件-设备技术参数汇编.docx',
    markdown: '# 技术参数\n\n1. 系统应满足以下技术要求。\n2. 规格要求见下表。',
  }), false);
});

test('main tender with format chapter stays a template candidate', () => {
  const role = classifyTenderSourceFile({
    fileName: '项目招标文件.docx',
    markdown: '# 招标公告\n\n## 投标人须知\n\n## 评标办法\n\n## 投标文件格式\n\n组成及格式如下。',
  });
  assert.ok(role === 'official_format_template' || role === 'main_tender');
  assert.equal(isOfficialFormatTemplateCandidate({
    fileName: '项目招标文件.docx',
    markdown: '# 招标公告\n\n## 投标人须知\n\n## 评标办法\n\n## 投标文件格式\n\n组成及格式如下。',
  }), true);
});

test('combined markdown labels each source so later analysis can find a standalone tech file', () => {
  const combined = combineTenderSourceMarkdown([
    { fileName: '主招标文件.docx', markdown: '# 招标公告\n请见投标人须知。' },
    { fileName: '技术要求分册.docx', markdown: '# 技术要求\n处理器主频不低于 3GHz。' },
  ]);
  assert.match(combined, /来源文件：主招标文件/);
  assert.match(combined, /来源文件：技术要求分册/);
  assert.match(combined, /技术要求文件/);
  const ordered = orderSourcesForBidAnalysisTask('technicalRequirements', [
    { fileName: '主招标文件.docx', markdown: '# 招标公告\n请见投标人须知与评标办法。' },
    { fileName: '技术要求分册.docx', markdown: '# 技术要求\n处理器主频不低于 3GHz。规格要求如下。' },
  ]);
  assert.equal(ordered[0].fileName, '技术要求分册.docx');
});
