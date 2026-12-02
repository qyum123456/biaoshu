import assert from 'node:assert/strict';
import test from 'node:test';
import { assembleBidAnalysisSystemContent, buildTenderContextMessages, stableSystemPrompt } from './bidAnalysis';
import { buildBidAnalysisStructuredContext } from './bidAnalysisStructuredContext';
import { formatMarkdownFromIndex, promptMarkdownFromTenderBlockIndex } from '../../technical-plan/tenderBlockIndex';

test('确认项提示把格式树附录和标段说明并入第一条 system，避免模型拒绝后续 system 消息', () => {
  const structured = buildBidAnalysisStructuredContext({
    extract: {
      officialFormatTree: [{ title: '商务部分格式', children: [{ title: '投标函' }] }],
      requirements: [{ kind: '要求', title: '完成时限', quote: '2025年11月30日前完成交付。' }],
    },
  });
  const messages = buildTenderContextMessages('招标全文。', '当前选择标段：第一标段', stableSystemPrompt, structured);
  assert.equal(messages.filter((message) => message.role === 'system').length, 1);
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /投标资料分析助手/);
  assert.match(messages[0].content, /当前选择标段：第一标段/);
  assert.match(messages[0].content, /已锁定的投标文件格式树/);
  assert.match(messages[0].content, /2025年11月30日前完成交付/);
  assert.equal(messages[1].role, 'user');
  assert.match(messages[1].content, /招标全文/);
  assert.equal(messages.some((message, index) => message.role === 'system' && index > 0), false);
});

test('没有附录时仍只有一条位于开头的 system 消息', () => {
  const messages = buildTenderContextMessages('招标全文。');
  assert.equal(messages.map((message) => message.role).join(','), 'system,user');
  assert.equal(assembleBidAnalysisSystemContent(stableSystemPrompt), stableSystemPrompt);
});

test('索引缺少 officialFormat 或结构异常时，确认项附录构建不能抛错', () => {
  const brokenIndex = { blocks: [{ type: 'text', text: '★指标', heading_path: ['技术要求'] }] };
  assert.equal(formatMarkdownFromIndex(brokenIndex as never), '');
  assert.equal(promptMarkdownFromTenderBlockIndex(brokenIndex as never, { scope: 'format' }), '');
  const text = buildBidAnalysisStructuredContext({
    index: brokenIndex,
    formatMarkdown: promptMarkdownFromTenderBlockIndex(brokenIndex as never, { scope: 'format' }),
  });
  assert.match(text, /★指标|分块索引摘录/);
});

test('结构化附录为空或被截断时仍返回可用字符串，不阻断确认项', () => {
  assert.equal(buildBidAnalysisStructuredContext({}), '');
  const huge = buildBidAnalysisStructuredContext({
    extract: {
      officialFormatTree: Array.from({ length: 200 }, (_, index) => ({ title: `章节${index}` })),
      requirements: Array.from({ length: 80 }, (_, index) => ({
        kind: '要求',
        title: `要求${index}`,
        quote: '摘录内容。'.repeat(80),
      })),
    },
    maxChars: 800,
  });
  assert.ok(huge.includes('[结构化依据已截断]') || huge.length <= 900);
  assert.doesNotThrow(() => buildTenderContextMessages('正文', '', stableSystemPrompt, huge));
  const messages = buildTenderContextMessages('正文', '', stableSystemPrompt, huge);
  assert.equal(messages.filter((message) => message.role === 'system').length, 1);
});
