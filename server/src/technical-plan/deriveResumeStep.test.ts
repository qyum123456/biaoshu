import { deriveResumeStep } from './store';

function task(status: string) {
  return {
    task_id: 't',
    type: 'x',
    status,
    progress: 0,
    logs: [],
    started_at: '',
    updated_at: '',
    pause_requested: false,
  };
}

const cases: Array<{ name: string; step: string; tasks: Record<string, ReturnType<typeof task> | undefined>; expected: string }> = [
  { name: '正文生成进行中', step: 'document-analysis', tasks: { contentGenerationTask: task('running') }, expected: 'content-edit' },
  { name: '旧全局事实任务进行中也回到正文生成', step: 'global-facts', tasks: { globalFactsTask: task('paused') }, expected: 'content-edit' },
  { name: '目录生成进行中', step: 'content-edit', tasks: { outlineGenerationTask: task('running') }, expected: 'outline-generation' },
  { name: '解析进行中', step: 'outline-generation', tasks: { bidAnalysisTask: task('pausing') }, expected: 'bid-analysis' },
  { name: '落库步骤是全局事实时迁到正文生成', step: 'global-facts', tasks: {}, expected: 'content-edit' },
  { name: '落库步骤是扩写改写时迁到正文生成', step: 'expand', tasks: {}, expected: 'content-edit' },
  { name: '正常正文步骤保持不变', step: 'content-edit', tasks: {}, expected: 'content-edit' },
  { name: '选择标书步骤保持不变', step: 'document-analysis', tasks: {}, expected: 'document-analysis' },
];

let failed = 0;
for (const item of cases) {
  const actual = deriveResumeStep(item.step, item.tasks);
  if (actual !== item.expected) {
    failed += 1;
    console.error(`FAIL  ${item.name}: expected ${item.expected}, got ${actual}`);
  } else {
    console.log(`PASS  ${item.name}`);
  }
}

if (failed > 0) {
  process.exit(1);
}
console.log(`\n=== ${cases.length - failed} PASS / ${failed} FAIL ===`);
