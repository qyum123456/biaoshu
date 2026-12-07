// 按文件名和正文启发式识别招标来源文件角色。
// 不写死某一个项目的文件名；单独的技术要求文件不得被当成官方投标文件格式套版。
export type TenderSourceFileRole = 'technical_requirement' | 'official_format_template' | 'main_tender' | 'unknown';

export interface TenderSourceClassifyInput {
  fileName?: string;
  markdown?: string;
  role?: string;
}

const TECH_PATTERNS = [/技术要求/, /技术参数/, /规格要求/, /技术指标/, /技术规范/, /技术规格/, /规格书/];
const FORMAT_PATTERNS = [/投标文件格式/, /响应文件格式/, /组成及格式/, /投标文件编制说明/, /响应文件编制/];
const MAIN_PATTERNS = [/招标公告/, /投标邀请/, /投标人须知/, /采购公告/, /评标办法/, /采购需求/, /招标文件/];

function countHits(text: string, patterns: RegExp[]): number {
  let count = 0;
  for (const pattern of patterns) {
    if (pattern.test(text)) count += 1;
  }
  return count;
}

export function classifyTenderSourceFile(input: TenderSourceClassifyInput): TenderSourceFileRole {
  const stored = String(input.role || '').trim();
  if (stored === 'technical_requirement' || stored === 'official_format_template' || stored === 'main_tender') {
    return stored;
  }
  const fileName = String(input.fileName || '');
  const stem = fileName.replace(/\.[^.\\/]+$/, '').replace(/^.*[\\/]/, '');
  const markdown = String(input.markdown || '').slice(0, 12000);
  const haystack = `${stem}\n${markdown}`;
  let techHits = countHits(haystack, TECH_PATTERNS);
  let formatHits = countHits(haystack, FORMAT_PATTERNS);
  let mainHits = countHits(haystack, MAIN_PATTERNS);
  if (/技术要求|技术参数|规格书|技术规范|技术规格/.test(stem)) techHits += 3;
  if (/投标文件格式|响应文件格式/.test(stem)) formatHits += 3;
  if (formatHits >= 2 && formatHits >= techHits) return 'official_format_template';
  if (techHits >= 2 && formatHits === 0 && mainHits <= 1) return 'technical_requirement';
  if (mainHits >= 2 || formatHits >= 1) return 'main_tender';
  return 'unknown';
}

export function isOfficialFormatTemplateCandidate(input: TenderSourceClassifyInput): boolean {
  return classifyTenderSourceFile(input) !== 'technical_requirement';
}

export function tenderSourceRoleLabel(role: TenderSourceFileRole): string {
  if (role === 'technical_requirement') return '技术要求文件';
  if (role === 'official_format_template') return '投标文件格式文件';
  if (role === 'main_tender') return '招标文件';
  return '招标文件';
}

export function combineTenderSourceMarkdown(sources: TenderSourceClassifyInput[]): string {
  const parts: string[] = [];
  for (const source of sources || []) {
    const markdown = String(source.markdown || '').trim();
    if (!markdown) continue;
    const fileName = String(source.fileName || '').trim() || '招标文件';
    const role = classifyTenderSourceFile(source);
    parts.push(`## 来源文件：${fileName}（${tenderSourceRoleLabel(role)}）\n\n${markdown}`);
  }
  return parts.join('\n\n');
}

export function orderSourcesForBidAnalysisTask<T extends TenderSourceClassifyInput>(taskId: string, sources: T[]): T[] {
  if (taskId !== 'technicalRequirements' || !sources?.length) return sources || [];
  const tech: T[] = [];
  const rest: T[] = [];
  for (const source of sources) {
    if (classifyTenderSourceFile(source) === 'technical_requirement') tech.push(source);
    else rest.push(source);
  }
  return tech.length ? [...tech, ...rest] : sources;
}
