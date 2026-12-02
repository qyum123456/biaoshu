import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildTenderStructuredExtract,
  requirementsForSection,
  structuredExtractSummary,
} from './tenderStructuredExtract';

const tender = `# 投标人须知

项目名称：示例智能化项目
招标编号：ABC-2026-01

# 采购需求

一、系统应当支持统一身份认证。
二、投标人必须提供运维保障方案。

# 评标办法

1. 技术方案（40分）：响应采购需求并说明实施路径。
2. 售后服务（20分）：说明运维保障和响应时间。

# 投标文件格式

## 一、投标函
## 二、开标一览表
## 三、技术方案
## 四、售后服务方案
`;

test('解析同时落下正式格式树、评分要求与可引用原文块，并挂到对应技术章节', () => {
  const extract = buildTenderStructuredExtract({
    tenderMarkdown: tender,
    now: () => new Date('2026-11-27T06:00:00.000Z'),
  });
  assert.ok(extract.officialFormatTree.some((node) => /技术方案/.test(node.title) || node.children.some((child) => /技术方案/.test(child.title))));
  assert.equal(extract.officialFormatSource, 'tender');
  assert.ok(extract.chunks.some((chunk) => chunk.kind === '评分' && chunk.quote.includes('40分')));
  assert.ok(extract.chunks.some((chunk) => chunk.kind === '需求' && chunk.quote.includes('统一身份认证')));
  assert.ok(extract.identifiers.some((line) => line.includes('ABC-2026-01') || line.includes('示例智能化项目')));
  const scoring = extract.requirements.filter((item) => item.kind === 'scoring' || item.kind === 'criterion');
  assert.ok(scoring.some((item) => item.quote.includes('40分') || item.weight));
  const afterSales = requirementsForSection(extract, '售后服务方案');
  assert.ok(afterSales.length > 0, '售后服务方案应挂到评分或要求条目');
  const summary = structuredExtractSummary(extract);
  assert.ok(summary.formatNodes >= 4);
  assert.ok(summary.requirementCount >= 2);
  assert.ok(summary.chunkCount >= 3);
  assert.equal(extract.extractedAt, '2026-11-27T06:00:00.000Z');
});

test('有原稿时优先用原稿格式树，而不是被拍扁后再猜标题', () => {
  const original = `# 投标文件格式\n\n## 1 投标函\n## 2 技术方案\n`;
  const flattened = `# 其它章节\n\n正文\n`;
  const extract = buildTenderStructuredExtract({
    tenderMarkdown: flattened,
    tenderOriginalMarkdown: original,
  });
  assert.equal(extract.officialFormatSource, 'tender-original');
  assert.ok(extract.officialFormatTree.some((node) => /投标函|技术方案/.test(node.title) || node.children.some((child) => /投标函|技术方案/.test(child.title))));
  assert.ok(extract.chunks.every((chunk) => chunk.source === 'tender-original'));
});
