import type { BidStructureExtractionResult, ExtractedEvidence, ExtractedNode, ExtractedPart, ExtractedOutput } from './types';

function key(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function uniqueEvidence(values: ExtractedEvidence[]): ExtractedEvidence[] {
  const seen = new Set<string>();
  return values.filter(value => {
    const signature = `${value.sourceId}\0${value.quote.replace(/\s+/g, ' ').trim()}`;
    if (seen.has(signature)) return false;
    seen.add(signature);
    return true;
  });
}

function hasConflictingValue(a: string, b: string): boolean {
  return a !== b && a !== 'unknown' && b !== 'unknown';
}

function recordConflict(
  topic: string,
  statements: ExtractedEvidence[],
  conflicts: BidStructureExtractionResult['conflicts'],
  unresolved: BidStructureExtractionResult['unresolvedItems'],
): void {
  const evidence = uniqueEvidence(statements);
  if (evidence.length >= 2) conflicts.push({ topic, statements: evidence });
  else unresolved.push({ message: `${topic}出现不一致结论，但无法取得两条独立原文依据，需人工确认`, severity: 'error' });
}

function mergeNodeInto(target: ExtractedNode, next: ExtractedNode, conflicts: BidStructureExtractionResult['conflicts'], unresolved: BidStructureExtractionResult['unresolvedItems']): void {
  const originalEvidence = target.evidence;
  target.evidence = uniqueEvidence([...target.evidence, ...next.evidence]);
  if (hasConflictingValue(target.kind, next.kind)) {
    const statements = uniqueEvidence([...originalEvidence, ...next.evidence]);
    recordConflict(`节点“${target.title}”的类型`, statements, conflicts, unresolved);
    target.kind = 'unknown';
  } else if (target.kind === 'unknown') target.kind = next.kind;
  if (hasConflictingValue(target.requiredness, next.requiredness)) {
    const statements = uniqueEvidence([...originalEvidence, ...next.evidence]);
    recordConflict(`节点“${target.title}”的强制性`, statements, conflicts, unresolved);
    target.requiredness = 'unknown';
  } else if (target.requiredness === 'unknown') target.requiredness = next.requiredness;
  if (!target.instructions && next.instructions) target.instructions = next.instructions;
  mergeFields(target, next, conflicts, unresolved);
  mergeTables(target, next, conflicts, unresolved);
  for (const candidate of next.children) {
    const existing = target.children.find(child => key(child.title) === key(candidate.title));
    if (existing) mergeNodeInto(existing, candidate, conflicts, unresolved);
    else target.children.push(structuredClone(candidate));
  }
  target.children.sort((a, b) => a.order - b.order);
}

function mergeFields(target: ExtractedNode, next: ExtractedNode, conflicts: BidStructureExtractionResult['conflicts'], unresolved: BidStructureExtractionResult['unresolvedItems']): void {
  for (const field of next.fields) {
    const existing = target.fields.find(item => key(item.name) === key(field.name));
    if (!existing) { target.fields.push(structuredClone(field)); continue; }
    const firstEvidence = existing.evidence;
    existing.evidence = uniqueEvidence([...existing.evidence, ...field.evidence]);
    if (hasConflictingValue(existing.requiredness, field.requiredness)) {
      const statements = uniqueEvidence([...firstEvidence, ...field.evidence]);
      recordConflict(`字段“${field.name}”的强制性`, statements, conflicts, unresolved);
      existing.requiredness = 'unknown';
    }
    if (existing.dataType !== field.dataType && existing.dataType !== 'unknown' && field.dataType !== 'unknown') {
      const statements = uniqueEvidence([...firstEvidence, ...field.evidence]);
      recordConflict(`字段“${field.name}”的数据类型`, statements, conflicts, unresolved);
      existing.dataType = 'unknown';
    } else if (existing.dataType === 'unknown') existing.dataType = field.dataType;
    if (!existing.instruction) existing.instruction = field.instruction;
  }
  target.fields.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

function mergeTables(target: ExtractedNode, next: ExtractedNode, conflicts: BidStructureExtractionResult['conflicts'], unresolved: BidStructureExtractionResult['unresolvedItems']): void {
  for (const table of next.tables) {
    const existing = target.tables.find(item => key(item.title) === key(table.title));
    if (!existing) { target.tables.push(structuredClone(table)); continue; }
    existing.evidence = uniqueEvidence([...existing.evidence, ...table.evidence]);
    const firstColumns = existing.columns.map(key).join('|');
    const nextColumns = table.columns.map(key).join('|');
    if (firstColumns && nextColumns && firstColumns !== nextColumns) {
      const statements = uniqueEvidence([...existing.evidence, ...table.evidence]);
      recordConflict(`表格“${table.title}”的字段列`, statements, conflicts, unresolved);
      existing.columns = [];
    } else if (!existing.columns.length) existing.columns = [...table.columns];
  }
}

function mergePartInto(target: ExtractedPart, next: ExtractedPart, conflicts: BidStructureExtractionResult['conflicts'], unresolved: BidStructureExtractionResult['unresolvedItems']): void {
  const previousEvidence = target.evidence;
  target.evidence = uniqueEvidence([...target.evidence, ...next.evidence]);
  if (hasConflictingValue(target.kind, next.kind)) {
    const statements = uniqueEvidence([...previousEvidence, ...next.evidence]);
    recordConflict(`部分“${target.title}”的类型`, statements, conflicts, unresolved);
    target.kind = 'unknown';
  } else if (target.kind === 'unknown') target.kind = next.kind;
  if (hasConflictingValue(target.requiredness, next.requiredness)) {
    const statements = uniqueEvidence([...previousEvidence, ...next.evidence]);
    recordConflict(`部分“${target.title}”的强制性`, statements, conflicts, unresolved);
    target.requiredness = 'unknown';
  } else if (target.requiredness === 'unknown') target.requiredness = next.requiredness;
  if (!target.instructions) target.instructions = next.instructions;
  for (const node of next.nodes) {
    const existing = target.nodes.find(item => key(item.title) === key(node.title));
    if (existing) mergeNodeInto(existing, node, conflicts, unresolved);
    else target.nodes.push(structuredClone(node));
  }
  target.nodes.sort((a, b) => a.order - b.order);
}

function mergeOutputInto(target: ExtractedOutput, next: ExtractedOutput, conflicts: BidStructureExtractionResult['conflicts'], unresolved: BidStructureExtractionResult['unresolvedItems']): void {
  const previousEvidence = target.evidence;
  target.evidence = uniqueEvidence([...target.evidence, ...next.evidence]);
  if (hasConflictingValue(target.splitRequirement, next.splitRequirement)) {
    const statements = uniqueEvidence([...previousEvidence, ...next.evidence]);
    recordConflict(`输出“${target.label}”的合并/拆分方式`, statements, conflicts, unresolved);
    target.splitRequirement = 'unknown';
  } else if (target.splitRequirement === 'unknown') target.splitRequirement = next.splitRequirement;
  if (hasConflictingValue(target.requiredness, next.requiredness)) {
    recordConflict(`输出“${target.label}”的必选性`, [...previousEvidence, ...next.evidence], conflicts, unresolved);
    target.requiredness = 'unknown';
  } else if (target.requiredness === 'unknown') target.requiredness = next.requiredness;
  const formats = new Set([...target.formats, ...next.formats]);
  target.formats = formats.size > 1 && formats.has('unknown') ? ['unknown'] : [...formats];
  target.partTitles = [...new Set([...target.partTitles, ...next.partTitles])];
  if (!target.fileNamePattern) target.fileNamePattern = next.fileNamePattern;
}

export function mergeBidStructureResults(results: BidStructureExtractionResult[]): BidStructureExtractionResult {
  const merged: BidStructureExtractionResult = { outputMode: 'unknown', outputs: [], parts: [], conflicts: [], unresolvedItems: [] };
  const declaredModes = new Set(results.map(result => result.outputMode).filter(mode => mode !== 'unknown'));
  if (declaredModes.size === 1) merged.outputMode = [...declaredModes][0];
  else if (declaredModes.size > 1) {
    recordConflict('投标文件输出模式', results.flatMap(result => result.outputs.flatMap(output => output.evidence)), merged.conflicts, merged.unresolvedItems);
  }

  for (const result of results) {
    merged.conflicts.push(...result.conflicts);
    merged.unresolvedItems.push(...result.unresolvedItems);
    for (const part of result.parts) {
      const existing = merged.parts.find(item => key(item.title) === key(part.title));
      if (existing) mergePartInto(existing, part, merged.conflicts, merged.unresolvedItems);
      else merged.parts.push(structuredClone(part));
    }
    for (const output of result.outputs) {
      const existing = merged.outputs.find(item => key(item.label) === key(output.label));
      if (existing) mergeOutputInto(existing, output, merged.conflicts, merged.unresolvedItems);
      else merged.outputs.push(structuredClone(output));
    }
  }

  merged.parts.sort((a, b) => a.order - b.order);
  merged.outputs.sort((a, b) => a.order - b.order);
  if (!merged.parts.length) merged.unresolvedItems.push({ message: '未发现招标文件明确列出的投标文件组成。', severity: 'error' });
  if (!merged.outputs.length || merged.outputMode === 'unknown') {
    merged.outputMode = 'unknown';
    merged.unresolvedItems.push({ message: '招标文件未明确确定最终递交文件的拆分方式。', severity: 'error' });
  }
  return {
    ...merged,
    conflicts: [...new Map(merged.conflicts.map(item => [`${key(item.topic)}:${item.statements.map(evidence => evidence.quote).sort().join('|')}`, item])).values()],
    unresolvedItems: [...new Map(merged.unresolvedItems.map(item => [`${item.severity}:${item.message}`, item])).values()],
  };
}
