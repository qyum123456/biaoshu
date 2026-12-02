import assert from 'node:assert/strict';
import test from 'node:test';
import { createLegacyInstructionalSlotRunner } from './legacyInstructionalSlotRunner';

test('legacy official slot runner keeps evidenced fills and blanks inventable facts', async () => {
  const prompts: string[] = [];
  const runner = createLegacyInstructionalSlotRunner({
    collectJsonResponse: async (options) => {
      prompts.push(options.messages.map((message) => message.content).join('\n'));
      return {
        fills: [
          { anchorId: 'slot-name', value: '某某科技有限公司', evidence: '投标人名称：某某科技有限公司', status: 'filled' },
          { anchorId: 'slot-legal', value: '', evidence: '', status: 'insufficient_evidence' },
          { anchorId: 'slot-account', value: '622200000000', evidence: '', status: 'insufficient_evidence' },
        ],
      };
    },
  });

  const fills = await runner({
    slots: [
      { anchorId: 'slot-name', text: '投标人名称', header: '投标人名称' },
      { anchorId: 'slot-legal', text: '法定代表人', header: '法定代表人' },
      { anchorId: 'slot-account', text: '账号', header: '账号' },
    ],
    context: {
      knowledgeMarkdown: '投标人名称：某某科技有限公司',
      sectionMarkdown: '',
    },
  } as any);

  assert.deepEqual(fills, [
    { anchorId: 'slot-name', value: '某某科技有限公司', evidence: '投标人名称：某某科技有限公司', status: 'filled' },
    { anchorId: 'slot-legal', value: '', evidence: '', status: 'insufficient_evidence' },
    { anchorId: 'slot-account', value: '', evidence: '', status: 'insufficient_evidence' },
  ]);
  assert.match(prompts[0] || '', /不得编造/);
  assert.match(prompts[0] || '', /insufficient_evidence/);
  assert.match(prompts[0] || '', /某某科技有限公司/);
});

test('legacy official slot runner returns no fills when the JSON helper is unavailable', async () => {
  const runner = createLegacyInstructionalSlotRunner({});
  const fills = await runner({
    slots: [{ anchorId: 'slot-name', text: '投标人名称' }],
    context: { knowledgeMarkdown: '投标人名称：某某科技有限公司' },
  } as any);
  assert.deepEqual(fills, []);
});
