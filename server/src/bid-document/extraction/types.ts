export type ExtractionCertainty = 'explicit' | 'inferred' | 'unknown';
export type ExtractedRequiredness = 'required' | 'optional' | 'conditional' | 'unknown';

export interface ExtractedEvidence {
  sourceId: string;
  quote: string;
  sourceHeading?: string;
  certainty: ExtractionCertainty;
}

export interface ExtractedField {
  name: string;
  dataType: 'string' | 'number' | 'date' | 'company' | 'person' | 'signature' | 'seal' | 'unknown';
  requiredness: ExtractedRequiredness;
  instruction?: string;
  evidence: ExtractedEvidence[];
}

export interface ExtractedTableHint {
  title: string;
  columns: string[];
  rowRequirement?: string;
  requiredness: ExtractedRequiredness;
  evidence: ExtractedEvidence[];
}

export interface ExtractedNode {
  title: string;
  kind: 'cover' | 'toc' | 'fixed_form' | 'fixed_table' | 'attachment' | 'generated_content' | 'response_table' | 'composite' | 'unknown';
  requiredness: ExtractedRequiredness;
  order: number;
  instructions?: string;
  evidence: ExtractedEvidence[];
  fields: ExtractedField[];
  tables: ExtractedTableHint[];
  children: ExtractedNode[];
}

export interface ExtractedPart {
  title: string;
  kind: 'business' | 'technical' | 'price' | 'qualification' | 'appendix' | 'custom' | 'unknown';
  requiredness: ExtractedRequiredness;
  order: number;
  instructions: string;
  evidence: ExtractedEvidence[];
  nodes: ExtractedNode[];
}

export interface ExtractedOutput {
  order: number;
  label: string;
  fileNamePattern?: string;
  requiredness: ExtractedRequiredness;
  splitRequirement: 'separate' | 'combined' | 'unknown';
  formats: Array<'docx' | 'pdf' | 'zip' | 'source_docx' | 'unknown'>;
  partTitles: string[];
  evidence: ExtractedEvidence[];
}

export interface BidStructureExtractionResult {
  outputMode: 'single_document' | 'multiple_documents' | 'tender_defined' | 'unknown';
  outputs: ExtractedOutput[];
  parts: ExtractedPart[];
  conflicts: Array<{ topic: string; statements: ExtractedEvidence[] }>;
  unresolvedItems: Array<{ message: string; severity: 'error' | 'warning'; evidence?: ExtractedEvidence }>;
}

export interface TenderMarkdownSource {
  sourceId: string;
  fileName: string;
  content: string;
  contentHash?: string;
  parserLabel?: string;
  sourceFileHash?: string;
}
