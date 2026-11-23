import assert from 'node:assert/strict';
import test from 'node:test';
import { saveUserConfig } from './store';

test('saveUserConfig persists the selected default export template', async () => {
  let data: Record<string, unknown> = {};
  const prisma = {
    userConfig: {
      upsert: async () => ({ data }),
      update: async ({ data: patch }: { data: { data: Record<string, unknown> } }) => {
        data = patch.data;
        return { data };
      },
    },
    appConfig: {
      upsert: async () => ({ data: {} }),
    },
  } as any;

  const result = await saveUserConfig(prisma, 7, { default_export_template_id: 'tpl-hospital' });
  assert.equal(data.default_export_template_id, 'tpl-hospital');
  assert.equal(result.config.default_export_template_id, 'tpl-hospital');
});
