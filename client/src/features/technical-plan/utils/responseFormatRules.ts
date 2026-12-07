import type { ExportFormatConfig, HeadingStyleConfig } from '../../../shared/types/exportFormat';
import { parseBidAnalysisJsonObject, unwrapBidAnalysisContent } from '../../../../../shared/bidAnalysisContent.mjs';

export interface ResponseFormatRules {
  sourceAvailable: boolean;
  sourcePreview: string;
  applied: string[];
  unresolved: string[];
  patch: Partial<ExportFormatConfig>;
}

const FONT_NAMES = ['宋体', '黑体', '楷体', '仿宋', '微软雅黑', '等线', '新宋体'];
const SIZE_NAMES = ['初号', '小初', '一号', '小一', '二号', '小二', '三号', '小三', '四号', '小四', '五号', '小五', '六号', '小六'];

function firstMatch(text: string, patterns: RegExp[]): string {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match?.[1]) return match[1].trim();
  }
  return '';
}

function numberMatch(text: string, patterns: RegExp[]): number | null {
  const raw = firstMatch(text, patterns);
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function cmValue(text: string, patterns: RegExp[]): number | null {
  const match = patterns.map((pattern) => pattern.exec(text)).find(Boolean);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  return match[2]?.toLowerCase() === 'mm' ? Math.round(value / 10 * 10) / 10 : value;
}

function replaceHeading(headings: HeadingStyleConfig[], index: number, patch: Partial<HeadingStyleConfig>): HeadingStyleConfig[] {
  return headings.map((heading, headingIndex) => headingIndex === index ? { ...heading, ...patch } : heading);
}

export function extractResponseFormatRules(content: string): ResponseFormatRules {
  const source = String(content || '').trim();
  const result: ResponseFormatRules = {
    sourceAvailable: Boolean(source),
    sourcePreview: (unwrapBidAnalysisContent(source) || source).slice(0, 220),
    applied: [],
    unresolved: [],
    patch: {},
  };
  if (!source) return result;

  // 先去 <escape>/代码块外壳再解析 JSON，避免把字段名误当成排版规则。
  const unwrapped = unwrapBidAnalysisContent(source);
  let structured: Record<string, unknown> | null = parseBidAnalysisJsonObject(unwrapped);
  if (structured) {
    const page: Record<string, unknown> = {};
    const body: Record<string, unknown> = {};
    const root: Record<string, unknown> = {};
    const headingOverride: Partial<HeadingStyleConfig> = {};
    const text = (key: string) => String(structured?.[key] || '').trim();
    const known = (value: string, values: string[]) => value && !/没有提及|未提及|unknown/i.test(value) && values.includes(value) ? value : '';
    const paperRaw = text('paper_size').toLowerCase().replace('16开', '16k');
    const paper = known(paperRaw, ['a3', 'a4', 'a5', 'b4', 'b5', '16k', 'letter', 'legal']);
    if (paper) { page.paper_size = paper; result.applied.push(`纸张：${paper.toUpperCase()}`); }
    const orientation = known(text('orientation').toLowerCase(), ['portrait', 'landscape']);
    if (orientation) { page.orientation = orientation; result.applied.push(`页面方向：${orientation === 'landscape' ? '横向' : '纵向'}`); }
    const font = known(text('body_font'), FONT_NAMES);
    const size = known(text('body_size'), SIZE_NAMES);
    if (font) { body.font = font; result.applied.push(`正文：${font}`); }
    if (size) { body.size = size; result.applied.push(`正文：${size}`); }
    const line = Number.parseFloat(text('line_spacing_multiple'));
    if (Number.isFinite(line) && line >= 0.5 && line <= 5) { body.line_spacing_multiple = line; result.applied.push(`正文行距：${line}倍`); }
    const indent = Number.parseFloat(text('first_line_indent_chars'));
    if (Number.isFinite(indent) && indent >= 0 && indent <= 10) { body.first_line_indent_chars = indent; result.applied.push(`首行缩进：${indent}字符`); }
    const headingFont = known(text('heading_font'), FONT_NAMES);
    const headingSize = known(text('heading_size'), SIZE_NAMES);
    if (headingFont) headingOverride.font = headingFont;
    if (headingSize) headingOverride.size = headingSize;
    if (headingFont || headingSize) result.applied.push(`标题：${[headingFont, headingSize].filter(Boolean).join('、')}`);
    for (const key of ['top', 'bottom', 'left', 'right']) {
      const value = Number.parseFloat(text(`margin_${key}_cm`));
      if (Number.isFinite(value) && value >= 0 && value <= 10) { page[`margin_${key}_cm`] = value; result.applied.push(`${key}边距：${value}厘米`); }
    }
    if (text('heading_level1_page_break_before').toLowerCase() === 'true') { root.heading_level1_page_break_before = true; result.applied.push('一级标题：另起一页'); }
    if (text('page_number_required').toLowerCase() === 'true') { page.page_number_enabled = true; result.applied.push('页码：启用'); }
    if (/(?:签字|盖章|密封|装订|固定格式|附件格式|空白表格)/.test(source)) result.unresolved.push('签字、盖章、密封、装订或固定附件表格需要导出后人工核对。');
    if (Array.isArray(structured.required_sections) || Array.isArray(structured.required_attachments) || structured.numbering_rule) result.unresolved.push('响应文件组成、附件顺序和编号规则需要检查生成目录及附件顺序。');
    result.patch = { ...root, ...(Object.keys(page).length ? { page } : {}), ...(Object.keys(body).length ? { body_text: body } : {}), ...(Object.keys(headingOverride).length ? { heading_override: headingOverride } : {}) } as Partial<ExportFormatConfig>;
    if (!result.applied.length) result.unresolved.push('格式规范 JSON 未提取到可应用字段，请人工核对原招标文件。');
    return result;
  }

  const page: Record<string, unknown> = {};
  const body: Record<string, unknown> = {};
  const root: Record<string, unknown> = {};
  const headingOverride: Partial<HeadingStyleConfig> = {};

  const paper = firstMatch(unwrapped, [/(?:纸张|页面尺寸|用纸)[^\n，。；;:：]*?(A3|A4|A5|B4|B5|16开|16K|Letter|Legal)/i]);
  if (paper) {
    const normalized = paper.toLowerCase() === '16k' ? '16k' : paper.toLowerCase();
    if (['a3', 'a4', 'a5', 'b4', 'b5', 'letter', 'legal', '16k'].includes(normalized)) {
      page.paper_size = normalized;
      result.applied.push(`纸张：${paper.toUpperCase()}`);
    }
  }

  if (/(横向|横版|landscape)/i.test(unwrapped) && /(?:页面|纸张|排版|版式)/i.test(unwrapped)) {
    page.orientation = 'landscape';
    result.applied.push('页面方向：横向');
  } else if (/(纵向|竖版|portrait)/i.test(unwrapped) && /(?:页面|纸张|排版|版式)/i.test(unwrapped)) {
    page.orientation = 'portrait';
    result.applied.push('页面方向：纵向');
  }

  const marginPatterns: Array<[keyof typeof page, RegExp[]]> = [
    ['margin_top_cm', [/(?:上|顶部|上边)[^\n，。；;:：]{0,12}(\d+(?:\.\d+)?)\s*(cm|厘米|mm|毫米)/i]],
    ['margin_bottom_cm', [/(?:下|底部|下边)[^\n，。；;:：]{0,12}(\d+(?:\.\d+)?)\s*(cm|厘米|mm|毫米)/i]],
    ['margin_left_cm', [/(?:左|左侧|左边)[^\n，。；;:：]{0,12}(\d+(?:\.\d+)?)\s*(cm|厘米|mm|毫米)/i]],
    ['margin_right_cm', [/(?:右|右侧|右边)[^\n，。；;:：]{0,12}(\d+(?:\.\d+)?)\s*(cm|厘米|mm|毫米)/i]],
  ];
  for (const [key, patterns] of marginPatterns) {
    const value = cmValue(unwrapped, patterns);
    if (value !== null && value >= 0 && value <= 10) {
      page[key] = value;
      result.applied.push(`${String(key).replace('margin_', '').replace('_cm', '')}边距：${value}厘米`);
    }
  }

  const bodyFont = FONT_NAMES.find((font) => new RegExp(`(?:正文|文字|内容)[^\\n]{0,30}${font}`).test(unwrapped));
  if (bodyFont) {
    body.font = bodyFont;
    result.applied.push(`正文：${bodyFont}`);
  }
  const bodySize = SIZE_NAMES.find((size) => new RegExp(`(?:正文|文字|内容)[^\\n]{0,30}${size}`).test(unwrapped));
  if (bodySize) {
    body.size = bodySize;
    result.applied.push(`正文：${bodySize}`);
  }
  const lineSpacing = numberMatch(unwrapped, [/(?:正文|行距|行间距)[^\n]{0,20}(\d+(?:\.\d+)?)\s*倍/]);
  if (lineSpacing !== null && lineSpacing >= 0.5 && lineSpacing <= 5) {
    body.line_spacing_multiple = lineSpacing;
    result.applied.push(`正文行距：${lineSpacing}倍`);
  }
  const indent = numberMatch(unwrapped, [/(?:首行缩进|首行)[^\n]{0,15}(\d+(?:\.\d+)?)\s*(?:个)?字符/]);
  if (indent !== null && indent >= 0 && indent <= 10) {
    body.first_line_indent_chars = indent;
    result.applied.push(`首行缩进：${indent}字符`);
  }

  const headingFont = FONT_NAMES.find((font) => new RegExp(`(?:标题|一级标题|章节标题)[^\\n]{0,30}${font}`).test(unwrapped));
  const headingSize = SIZE_NAMES.find((size) => new RegExp(`(?:标题|一级标题|章节标题)[^\\n]{0,30}${size}`).test(unwrapped));
  if (headingFont || headingSize) {
    if (headingFont) headingOverride.font = headingFont;
    if (headingSize) headingOverride.size = headingSize;
    result.applied.push(`标题：${[headingFont, headingSize].filter(Boolean).join('、')}`);
  }

  if (/(?:一级标题|章标题)[^\n]{0,30}(?:另起一页|分页|新页)/.test(unwrapped)) {
    root.heading_level1_page_break_before = true;
    result.applied.push('一级标题：另起一页');
  }
  if (/(?:页码|页脚)[^\n]{0,20}(?:显示|设置|添加|需要)/.test(unwrapped)) {
    page.page_number_enabled = true;
    result.applied.push('页码：启用');
  }

  if (/(?:签字|盖章|签章|骑缝章|密封|装订|固定格式|附件格式|空白表格)/.test(unwrapped)) {
    result.unresolved.push('签字、盖章、密封、装订或固定附件表格需要导出后人工核对。');
  }
  if (/(?:目录|章节顺序|文件组成|响应文件应包括|投标文件应包括)/.test(unwrapped)) {
    result.unresolved.push('响应文件组成和附件顺序已识别为内容要求，需检查生成目录与附件顺序是否一致。');
  }
  if (!result.applied.length) {
    result.unresolved.push('未识别到可自动应用的字体、字号、纸张、页边距或行距规则，请人工核对原招标文件。');
  }

  result.patch = {
    ...root,
    ...(Object.keys(page).length ? { page } : {}),
    ...(Object.keys(body).length ? { body_text: body } : {}),
    ...(Object.keys(headingOverride).length ? { heading_override: headingOverride } : {}),
  } as Partial<ExportFormatConfig>;
  return result;
}

export function applyResponseFormatRules(config: ExportFormatConfig, rules: ResponseFormatRules): ExportFormatConfig {
  const patch = rules.patch as Record<string, any>;
  return {
    ...config,
    ...(Object.keys(patch).length ? patch : {}),
    page: { ...config.page, ...(patch.page || {}) },
    body_text: { ...config.body_text, ...(patch.body_text || {}) },
    headings: config.headings.map((heading, index) => index === 0 ? { ...heading, ...(patch.heading_override || {}) } : { ...heading }),
  };
}
