import type { TenderMarkdownSource } from './types';

export interface BidAnalysisStructureHint {
  documentParts: Array<{ order: number; title: string; kind: string; requiredness: string; sourceHint?: string; instructions?: string; fields: unknown[]; tables: unknown[]; nodes?: unknown[] }>;
  attachments: Array<{ order: number; name: string; requiredness: string; purpose?: string; sourceHint?: string; fillInstructions?: string; fields: string[] }>;
  globalRequirements: string[];
  unresolvedItems: string[];
}

export interface BidAnalysisStructureContext {
  structureHint?: BidAnalysisStructureHint;
  responseFileRequirements?: string;
  fixedBidDocumentFormatStatus?: 'success' | 'missing' | 'invalid';
}

function successfulContent(tasks: Record<string, unknown> | undefined, id: string): string | undefined {
  const item = tasks?.[id];
  if (!item || typeof item !== 'object') return undefined;
  const record = item as Record<string, unknown>;
  return record.status === 'success' && typeof record.content === 'string' ? record.content : undefined;
}

function parseRecord(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function requiredness(value: unknown): string {
  const normalized = cleanString(value).toLocaleLowerCase();
  if (['required', '必需', '必须', '应当', '须'].includes(normalized)) return 'required';
  if (['optional', '可选', '可以'].includes(normalized)) return 'optional';
  if (['conditional', 'if_applicable', '如有', '如适用', '条件'].includes(normalized)) return 'conditional';
  return 'unknown';
}

export function adaptBidAnalysisStructure(tasks: Record<string, unknown> | undefined): BidAnalysisStructureContext {
  const fixedText = successfulContent(tasks, 'fixedBidDocumentFormat');
  const responseFileRequirements = successfulContent(tasks, 'responseFileRequirements');
  if (!fixedText) return { responseFileRequirements, fixedBidDocumentFormatStatus: 'missing' };
  const parsed = parseRecord(fixedText);
  if (!parsed) return { responseFileRequirements, fixedBidDocumentFormatStatus: 'invalid' };
  const documentParts = Array.isArray(parsed.document_parts) ? parsed.document_parts : [];
  const attachments = Array.isArray(parsed.attachments) ? parsed.attachments : [];
  const structureHint: BidAnalysisStructureHint = {
    documentParts: documentParts.flatMap((item, index) => {
      if (!item || typeof item !== 'object') return [];
      const row = item as Record<string, unknown>;
      const title = cleanString(row.title);
      if (!title) return [];
      return [{
        order: Number.isInteger(row.order) ? Number(row.order) : index,
        title,
        kind: cleanString(row.kind) || 'unknown',
        requiredness: requiredness(row.required),
        sourceHint: cleanString(row.source) || undefined,
        instructions: cleanString(row.instructions) || undefined,
        fields: Array.isArray(row.fields) ? row.fields : [],
        tables: Array.isArray(row.tables) ? row.tables : [],
        nodes: Array.isArray(row.nodes) ? row.nodes : [],
      }];
    }),
    attachments: attachments.flatMap((item, index) => {
      if (!item || typeof item !== 'object') return [];
      const row = item as Record<string, unknown>;
      const name = cleanString(row.name);
      if (!name) return [];
      return [{
        order: Number.isInteger(row.order) ? Number(row.order) : index,
        name,
        requiredness: requiredness(row.required),
        purpose: cleanString(row.purpose) || undefined,
        sourceHint: cleanString(row.source) || undefined,
        fillInstructions: cleanString(row.fill_instructions) || undefined,
        fields: Array.isArray(row.fields) ? row.fields.filter((value): value is string => typeof value === 'string') : [],
      }];
    }),
    globalRequirements: Array.isArray(parsed.global_requirements) ? parsed.global_requirements.filter((value): value is string => typeof value === 'string') : [],
    unresolvedItems: Array.isArray(parsed.unresolved_items) ? parsed.unresolved_items.filter((value): value is string => typeof value === 'string') : [],
  };
  return {
    structureHint,
    responseFileRequirements,
    fixedBidDocumentFormatStatus: Array.isArray(parsed.document_parts) && Array.isArray(parsed.attachments) ? 'success' : 'invalid',
  };
}

export function sourceHintMatchesText(sourceHint: string | undefined, source: TenderMarkdownSource): boolean {
  if (!sourceHint) return false;
  return source.content.toLocaleLowerCase().includes(sourceHint.toLocaleLowerCase());
}
