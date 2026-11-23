import Ajv2020 from 'ajv/dist/2020.js';
import schema from './schema/bid-structure-result.schema.json';
import type { BidStructureExtractionResult } from './types';

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validate = ajv.compile(schema);

const PART_KINDS = new Set(['business', 'technical', 'price', 'qualification', 'appendix', 'custom', 'unknown']);
const NODE_KINDS = new Set(['cover', 'toc', 'fixed_form', 'fixed_table', 'attachment', 'generated_content', 'response_table', 'composite', 'unknown']);
const FIELD_KINDS = new Set(['string', 'number', 'date', 'company', 'person', 'signature', 'seal', 'unknown']);
const REQUIREDNESS = new Set(['required', 'optional', 'conditional', 'unknown']);
const OUTPUT_FORMATS = new Set(['docx', 'pdf', 'zip', 'source_docx', 'unknown']);

function appendUnresolved(result: Record<string, unknown>, message: string): void {
  const unresolved = Array.isArray(result.unresolvedItems) ? result.unresolvedItems as Array<Record<string, unknown>> : [];
  unresolved.push({ message, severity: 'error' });
  result.unresolvedItems = unresolved;
}

function stripExtraProperties(record: Record<string, unknown>, allowed: string[], context: string, result: Record<string, unknown>): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (allowedSet.has(key)) continue;
    delete record[key];
    appendUnresolved(result, `${context}包含未定义字段“${key}”；该字段未采用，需人工复核模型输出。`);
  }
}

function sanitizeEvidenceList(value: unknown, context: string, result: Record<string, unknown>): void {
  if (!Array.isArray(value)) return;
  for (const evidence of value) {
    if (evidence && typeof evidence === 'object' && !Array.isArray(evidence)) {
      stripExtraProperties(evidence as Record<string, unknown>, ['sourceId', 'quote', 'sourceHeading', 'certainty'], `${context}证据`, result);
    }
  }
}

function sanitizeUnknownModelFields(result: Record<string, unknown>): void {
  stripExtraProperties(result, ['outputMode', 'outputs', 'parts', 'conflicts', 'unresolvedItems'], '提取结果', result);
  if (Array.isArray(result.unresolvedItems)) for (const item of result.unresolvedItems) {
    if (item && typeof item === 'object' && !Array.isArray(item)) stripExtraProperties(item as Record<string, unknown>, ['message', 'severity', 'evidence'], 'unresolved 项', result);
  }
  if (Array.isArray(result.conflicts)) for (const item of result.conflicts) {
    if (item && typeof item === 'object' && !Array.isArray(item)) stripExtraProperties(item as Record<string, unknown>, ['topic', 'statements'], '冲突项', result);
  }
  if (Array.isArray(result.outputs)) for (const item of result.outputs) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    stripExtraProperties(row, ['order', 'label', 'fileNamePattern', 'requiredness', 'splitRequirement', 'formats', 'partTitles', 'evidence'], `输出文件 ${String(row.label || '')}`, result);
    sanitizeEvidenceList(row.evidence, `输出文件 ${String(row.label || '')}`, result);
  }
  if (!Array.isArray(result.parts)) return;
  const visitNode = (value: unknown): void => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const node = value as Record<string, unknown>;
    stripExtraProperties(node, ['title', 'kind', 'requiredness', 'order', 'instructions', 'evidence', 'fields', 'tables', 'children'], `节点 ${String(node.title || '')}`, result);
    sanitizeEvidenceList(node.evidence, `节点 ${String(node.title || '')}`, result);
    if (Array.isArray(node.fields)) for (const fieldValue of node.fields) {
      if (!fieldValue || typeof fieldValue !== 'object' || Array.isArray(fieldValue)) continue;
      const field = fieldValue as Record<string, unknown>;
      stripExtraProperties(field, ['name', 'dataType', 'requiredness', 'instruction', 'evidence'], `字段 ${String(field.name || '')}`, result);
      sanitizeEvidenceList(field.evidence, `字段 ${String(field.name || '')}`, result);
    }
    if (Array.isArray(node.tables)) for (const tableValue of node.tables) {
      if (!tableValue || typeof tableValue !== 'object' || Array.isArray(tableValue)) continue;
      const table = tableValue as Record<string, unknown>;
      stripExtraProperties(table, ['title', 'columns', 'rowRequirement', 'requiredness', 'evidence'], `表格 ${String(table.title || '')}`, result);
      sanitizeEvidenceList(table.evidence, `表格 ${String(table.title || '')}`, result);
    }
    if (Array.isArray(node.children)) node.children.forEach(visitNode);
  };
  for (const partValue of result.parts) {
    if (!partValue || typeof partValue !== 'object' || Array.isArray(partValue)) continue;
    const part = partValue as Record<string, unknown>;
    stripExtraProperties(part, ['title', 'kind', 'requiredness', 'order', 'instructions', 'evidence', 'nodes'], `部分 ${String(part.title || '')}`, result);
    sanitizeEvidenceList(part.evidence, `部分 ${String(part.title || '')}`, result);
    if (Array.isArray(part.nodes)) part.nodes.forEach(visitNode);
  }
}

function normalizeRequiredness(value: unknown, context: string, result: Record<string, unknown>): unknown {
  if (typeof value === 'string' && REQUIREDNESS.has(value)) return value;
  appendUnresolved(result, `${context}的必选性/条件性类型无法识别，需人工确认。`);
  return 'unknown';
}

function normalizeEvidenceList(value: unknown, context: string, result: Record<string, unknown>): unknown {
  if (!Array.isArray(value)) return value;
  return value.filter((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return true;
    const evidence = item as Record<string, unknown>;
    if (typeof evidence.quote === 'string' && evidence.quote.trim().length < 4) {
      appendUnresolved(result, `${context}的第 ${index + 1} 条原文引用少于 4 个字符，不作为已核实证据。`);
      return false;
    }
    if (!['explicit', 'inferred', 'unknown'].includes(String(evidence.certainty || ''))) {
      appendUnresolved(result, `${context}的第 ${index + 1} 条证据 certainty 类型无法识别。`);
      evidence.certainty = 'unknown';
    }
    return true;
  });
}

function normalizeModelResult(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const result = structuredClone(input) as Record<string, unknown>;
  if (result.outputMode === undefined) result.outputMode = 'unknown';
  if (result.outputs === undefined) result.outputs = [];
  if (result.parts === undefined) result.parts = [];
  if (result.conflicts === undefined) result.conflicts = [];
  if (result.unresolvedItems === undefined) result.unresolvedItems = [];
  else if (Array.isArray(result.unresolvedItems)) {
    result.unresolvedItems = result.unresolvedItems.map(item => {
      if (typeof item === 'string') return { message: item, severity: 'warning' };
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const unresolved = item as Record<string, unknown>;
        if (typeof unresolved.severity !== 'string' || !['error', 'warning'].includes(unresolved.severity)) unresolved.severity = 'warning';
        return unresolved;
      }
      return { message: String(item ?? '模型返回了无法识别的 unresolved 项'), severity: 'warning' };
    });
  }
  sanitizeUnknownModelFields(result);
  if (!Array.isArray(result.parts)) return result;
  for (let partIndex = 0; partIndex < result.parts.length; partIndex += 1) {
    const part = result.parts[partIndex];
    if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
    const row = part as Record<string, unknown>;
    if (row.order === undefined) row.order = partIndex;
    if (row.instructions === undefined) row.instructions = '';
    if (row.evidence === undefined) row.evidence = [];
    if (row.nodes === undefined) row.nodes = [];
    if (typeof row.kind !== 'string' || !PART_KINDS.has(row.kind)) {
      appendUnresolved(result, `部分 ${String(row.title || partIndex + 1)} 的类型“${String(row.kind || '')}”超出支持枚举，映射为 unknown。`);
      row.kind = 'unknown';
    }
    row.requiredness = normalizeRequiredness(row.requiredness, `部分 ${String(row.title || partIndex + 1)}`, result);
    row.evidence = normalizeEvidenceList(row.evidence, `部分 ${String(row.title || partIndex + 1)}`, result);
    if (!Array.isArray(row.nodes)) continue;
    const visitNode = (nodeValue: unknown, path: string): void => {
      if (!nodeValue || typeof nodeValue !== 'object' || Array.isArray(nodeValue)) return;
      const node = nodeValue as Record<string, unknown>;
      if (node.order === undefined) {
        const pathIndex = Number(path.split('.').pop());
        node.order = Number.isInteger(pathIndex) ? pathIndex : 0;
      }
      if (node.evidence === undefined) node.evidence = [];
      if (node.fields === undefined) node.fields = [];
      if (node.tables === undefined) node.tables = [];
      if (node.children === undefined) node.children = [];
      if (typeof node.kind !== 'string' || !NODE_KINDS.has(node.kind)) {
        appendUnresolved(result, `节点 ${String(node.title || path)} 的类型“${String(node.kind || '')}”超出支持枚举，映射为 unknown。`);
        node.kind = 'unknown';
      }
      node.requiredness = normalizeRequiredness(node.requiredness, `节点 ${String(node.title || path)}`, result);
      node.evidence = normalizeEvidenceList(node.evidence, `节点 ${String(node.title || path)}`, result);
      if (Array.isArray(node.fields)) {
        for (let fieldIndex = 0; fieldIndex < node.fields.length; fieldIndex += 1) {
          const fieldValue = node.fields[fieldIndex];
          if (!fieldValue || typeof fieldValue !== 'object' || Array.isArray(fieldValue)) continue;
          const field = fieldValue as Record<string, unknown>;
          if (field.evidence === undefined) field.evidence = [];
          if (typeof field.dataType !== 'string' || !FIELD_KINDS.has(field.dataType)) {
            appendUnresolved(result, `字段 ${String(field.name || fieldIndex + 1)} 的类型无法识别，映射为 unknown。`);
            field.dataType = 'unknown';
          }
          field.requiredness = normalizeRequiredness(field.requiredness, `字段 ${String(field.name || fieldIndex + 1)}`, result);
          field.evidence = normalizeEvidenceList(field.evidence, `字段 ${String(field.name || fieldIndex + 1)}`, result);
        }
      }
      if (Array.isArray(node.tables)) {
        for (let tableIndex = 0; tableIndex < node.tables.length; tableIndex += 1) {
          const tableValue = node.tables[tableIndex];
          if (!tableValue || typeof tableValue !== 'object' || Array.isArray(tableValue)) continue;
          const table = tableValue as Record<string, unknown>;
          if (table.columns === undefined) table.columns = [];
          if (table.evidence === undefined) table.evidence = [];
          table.requiredness = normalizeRequiredness(table.requiredness, `表格 ${String(table.title || tableIndex + 1)}`, result);
          table.evidence = normalizeEvidenceList(table.evidence, `表格 ${String(table.title || tableIndex + 1)}`, result);
        }
      }
      if (Array.isArray(node.children)) node.children.forEach((child, index) => visitNode(child, `${path}.${index}`));
    };
    row.nodes.forEach((node, nodeIndex) => visitNode(node, `${partIndex}.${nodeIndex}`));
  }
  if (Array.isArray(result.outputs)) {
    for (let index = 0; index < result.outputs.length; index += 1) {
      const outputValue = result.outputs[index];
      if (!outputValue || typeof outputValue !== 'object' || Array.isArray(outputValue)) continue;
      const output = outputValue as Record<string, unknown>;
      if (output.order === undefined) output.order = index;
      if (output.formats === undefined) output.formats = ['unknown'];
      if (output.partTitles === undefined) output.partTitles = [];
      if (output.evidence === undefined) output.evidence = [];
      output.requiredness = normalizeRequiredness(output.requiredness, `输出文件 ${String(output.label || index + 1)}`, result);
      output.evidence = normalizeEvidenceList(output.evidence, `输出文件 ${String(output.label || index + 1)}`, result);
      if (Array.isArray(output.formats)) {
        output.formats = output.formats.map(format => {
          if (typeof format === 'string' && OUTPUT_FORMATS.has(format)) return format;
          appendUnresolved(result, `输出文件 ${String(output.label || index + 1)} 的格式“${String(format)}”无法识别。`);
          return 'unknown';
        });
      }
    }
  }
  return result;
}

export type ExtractionSchemaResult =
  | { ok: true; value: BidStructureExtractionResult }
  | { ok: false; issues: Array<{ path: string; message: string }> };

export function validateBidStructureExtractionResult(input: unknown): ExtractionSchemaResult {
  const normalized = normalizeModelResult(input);
  if (!validate(normalized)) {
    return {
      ok: false,
      issues: (validate.errors || []).map(error => ({ path: error.instancePath || '/', message: error.message || 'invalid value' })),
    };
  }
  return { ok: true, value: structuredClone(normalized) as unknown as BidStructureExtractionResult };
}
