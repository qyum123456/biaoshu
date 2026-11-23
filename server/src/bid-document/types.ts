export type BidDocumentStatus = 'draft' | 'parsed' | 'normalized' | 'pending_review' | 'confirmed' | 'compiling' | 'compiled' | 'validating' | 'valid' | 'invalid' | 'superseded';
export type ReviewStatus = 'unreviewed' | 'pending' | 'confirmed' | 'rejected';
export type ConfidenceLevel = 'high' | 'medium' | 'low' | 'unknown';
export type SourceKind = 'tender_markdown' | 'tender_source_file' | 'bid_analysis' | 'global_fact' | 'technical_plan' | 'knowledge_item' | 'enterprise_asset' | 'personnel' | 'user_input' | 'derived' | 'unknown';

export interface SourceRef {
  sourceId: string;
  documentId?: string;
  fileName?: string;
  contentHash?: string;
  kind: SourceKind;
  quote?: string;
  page?: number;
  pageEnd?: number;
  blockId?: string;
  markdownPath?: string;
  lineStart?: number;
  lineEnd?: number;
  bbox?: { x: number; y: number; width: number; height: number };
  originalTableId?: string;
  parserLabel?: string;
  capturedAt?: string;
}

export interface EvidenceRef {
  refs: SourceRef[];
  confidence: ConfidenceLevel;
  confidenceReason?: string;
  reviewStatus: ReviewStatus;
}

export type OutputFormat = 'docx' | 'pdf' | 'zip' | 'source_docx' | 'unknown';
export interface OutputTarget {
  outputId: string;
  fileNamePattern: string;
  label: string;
  partIds: string[];
  formats: OutputFormat[];
  required: boolean;
  order: number;
  deliveryMethod?: 'upload' | 'email' | 'physical' | 'unknown';
  packagingGroup?: string;
  styleProfileId?: string;
  status: ReviewStatus;
}

export interface BidDocumentIR {
  schema: 'bid-document-ir';
  schemaVersion: string;
  documentId: string;
  projectId: number;
  version: number;
  status: BidDocumentStatus;
  metadata: {
    projectName?: string;
    projectCode?: string;
    tenderTitle?: string;
    bidderName?: string;
    createdAt: string;
    updatedAt: string;
    createdBy?: number;
  };
  sourceDocuments: SourceRef[];
  outputPolicy: {
    outputMode: 'single_document' | 'multiple_documents' | 'tender_defined' | 'pending_review';
    outputs: OutputTarget[];
    packagingRules: Record<string, unknown>;
    evidence: EvidenceRef;
    unresolved: string[];
  };
  parts: BidDocumentPart[];
  nodes: BidDocumentNode[];
  forms: BidDocumentForm[];
  tables: BidDocumentTable[];
  fields: BidDocumentField[];
  styleProfiles: StyleProfile[];
  assets: Array<{ assetId: string; kind: string; path?: string; fileId?: string; required: boolean; evidence?: EvidenceRef }>;
  validationRules: ValidationRule[];
  unresolvedItems: Array<{ id: string; message: string; severity: 'error' | 'warning'; source?: EvidenceRef; resolved: boolean }>;
  provenance: {
    parserLabel?: string;
    extractionRunId?: string;
    templateSource?: string;
    derivedFromVersion?: number;
    sourceFiles?: Array<{ sourceId: string; fileName: string; contentHash?: string; parserLabel?: string; sourceFilePath?: string; sourceFileHash?: string }>;
    templateScope?: { sourceId: string; sourceFileHash: string; startBlockId: string; endBlockId: string; startBlockIndex: number; endBlockIndex: number };
  };
}

export type DocumentPartType = 'business' | 'technical' | 'price' | 'qualification' | 'appendix' | 'custom';
export interface BidDocumentPart {
  partId: string; type: DocumentPartType; name: string; order: number; required: boolean;
  nodeIds: string[]; styleProfileId: string; outputIds: string[]; evidence: EvidenceRef;
  reviewStatus: ReviewStatus; notes?: string[];
}

export type BidNodeType = 'composite' | 'cover' | 'toc' | 'heading' | 'paragraph' | 'generated_content' | 'fixed_form' | 'fixed_table' | 'response_table' | 'attachment' | 'image' | 'signature' | 'seal' | 'page_break' | 'section_break' | 'custom';
export type GenerationMode = 'fixed' | 'user_input' | 'data_binding' | 'technical_plan_reference' | 'ai_generate' | 'manual_review' | 'not_applicable';
export interface BidDocumentNode {
  nodeId: string; type: BidNodeType; name: string; order: number; parentId?: string;
  childIds: string[]; partId: string; source?: EvidenceRef; content?: string;
  contentRef?: { projectId: number; outlineNodeId: string; contentSectionId?: string; contentVersion?: number };
  generationMode: GenerationMode; binding?: Record<string, unknown>;
  requirement: { required: boolean; conditional?: string; emptyPolicy: 'error' | 'warning' | 'leave_blank' | 'omit'; requiresUserConfirmation?: boolean };
  styleProfileId?: string; tableId?: string; formId?: string; attachmentId?: string;
  templateAnchor?: TemplateAnchor;
  validationRuleIds: string[]; reviewStatus: ReviewStatus;
  status: 'draft' | 'ready' | 'missing_data' | 'confirmed' | 'error'; metadata?: Record<string, unknown>;
}

export interface BidDocumentForm {
  formId: string; title: string; fieldIds: string[]; layoutNodeIds: string[];
  signatureNodeIds: string[]; sealNodeIds: string[]; protectedStructure: boolean;
  evidence: EvidenceRef; reviewStatus: ReviewStatus;
}

export interface TableCell {
  cellId: string; row: number; column: number; rowSpan: number; colSpan: number;
  text?: string; blocks?: Array<Record<string, unknown>>; fieldIds: string[];
  widthTwips?: number; heightTwips?: number;
  horizontalAlignment?: 'left' | 'center' | 'right' | 'both';
  verticalAlignment?: 'top' | 'center' | 'bottom';
  margins?: { top: number; right: number; bottom: number; left: number };
  borders?: Record<string, Record<string, unknown>>; background?: string; evidence?: EvidenceRef;
}
export interface BidDocumentTable {
  tableId: string; title?: string; rowCount: number; columnCount: number; cells: TableCell[];
  columnWidthsTwips?: number[]; rowHeightsTwips?: number[]; widthTwips?: number;
  layout: 'fixed' | 'autofit'; repeatHeaderRows: number; allowRowBreak: boolean;
  keepTogether?: boolean; fieldIds: string[]; protectedStructure: boolean;
  originalImagePath?: string; evidence: EvidenceRef; reviewStatus: ReviewStatus;
}

export interface BidDocumentField {
  fieldId: string; label: string; dataType: string; required: boolean; sourceKind?: string;
  templateAnchor?: TemplateAnchor;
  sourceField?: string; value?: unknown; displayValue?: string; candidates: Array<Record<string, unknown>>;
  selectedCandidateId?: string; verificationRequired: boolean; reviewStatus: ReviewStatus;
  emptyPolicy: 'error' | 'warning' | 'leave_blank' | 'omit'; evidence?: EvidenceRef;
  validationRuleIds: string[];
}

export interface TemplateAnchor {
  id: string;
  kind: 'paragraph' | 'table-cell';
  sourceFileHash: string;
  expectedText: string;
  bodyBlockIndex: number;
  mode?: 'replace' | 'after';
}

export interface StyleProfile {
  styleProfileId: string; name: string; extends?: string;
  page: { paperSize: string; customWidthMm?: number; customHeightMm?: number; orientation: 'portrait' | 'landscape'; marginsCm: { top: number; right: number; bottom: number; left: number }; headerDistanceCm?: number; footerDistanceCm?: number; sectionStart: 'continuous' | 'next_page' | 'even_page' | 'odd_page'; firstPageDifferent?: boolean; oddEvenHeaders?: boolean };
  font: { name: string; sizeHalfPt: number; color: string; bold?: boolean; italic?: boolean };
  paragraph: { alignment: 'left' | 'center' | 'right' | 'both'; lineSpacingMultiple?: number; firstLineIndentChars?: number; spaceBeforePt?: number; spaceAfterPt?: number };
  heading?: Record<string, Record<string, unknown>>; table?: Record<string, unknown>;
  header?: Record<string, unknown>; footer?: Record<string, unknown>; pageNumber?: Record<string, unknown>;
  cover?: Record<string, unknown>; toc?: Record<string, unknown>; darkMarkRules?: Record<string, unknown>;
  overrides?: Record<string, unknown>;
}

export interface ValidationRule { ruleId: string; kind: 'structure' | 'field' | 'table' | 'style' | 'dark_mark' | 'file'; severity: 'error' | 'warning' | 'info'; expression: string; message: string; appliesTo?: string[]; evidence?: EvidenceRef }

export interface BidDocumentValidationIssue {
  code: string;
  message: string;
  path?: string;
  severity: 'error' | 'warning';
}

export type BidDocumentValidationResult =
  | { ok: true; value: BidDocumentIR; issues: BidDocumentValidationIssue[] }
  | { ok: false; issues: BidDocumentValidationIssue[] };
