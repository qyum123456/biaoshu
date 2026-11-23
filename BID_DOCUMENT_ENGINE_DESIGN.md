# Bid Document Engine 架构设计与改造实施方案

> 状态：设计阶段，只读分析与方案设计。本文不修改业务代码、Prisma Schema、API、依赖或部署配置。
>
> 证据标记：
>
> - **[A 现有能力]**：当前代码已直接实现。
> - **[B 建议新增]**：当前未形成实现，需要开发。
> - **[C 待验证]**：依赖真实文件、运行环境或库能力实验，不能只靠静态代码确认。

## 1. 项目现状与设计目标

当前项目是 React 19 + Fastify 5 + TypeScript + Prisma 6 + PostgreSQL 的 Web 标书系统。技术方案主流程已经存在：

~~~text
上传标书
→ 文件解析
→ 招标文件解析
→ 目录生成
→ 全局事实设定
→ 正文生成
→ 字数调整
→ 原方案覆盖检查
→ 一致性检查
→ 表格处理
→ Word 导出
~~~

实际代码目前解决的是“理解招标内容并生成技术方案 Word”。它还没有解决下面这条完整闭环：

~~~text
招标文件中的投标文件要求
→ 固定文件组成
→ 固定表单和固定表格
→ 多部分排版规则
→ 企业资料映射
→ 用户确认
→ 多文件/多分节编译
→ 结构、字段、格式和视觉校验
~~~

本阶段目标是增加一层 **Bid Document Engine**。它是连接招标要求、现有 TechnicalPlan、全局事实、企业资料和 DOCX/PDF 编译器的中间层，不替换现有技术方案工作流。

### 1.1 现有代码依据

| 结论 | 文件/函数 | 当前行为 |
|---|---|---|
| 任务由统一服务调度 | \`server/src/tasks/service.ts\`、\`startTyped()\` | 维护任务状态、锁、恢复和 SSE |
| 招标解析使用普通模型 | \`server/src/tasks/runners/bid-analysis.ts::runBidAnalysisTask\` | 读取 Prompt Catalog，先 projectOverview，再并发其余任务 |
| 固定格式目前是抽取结果 | \`server/src/tasks/utils/bidAnalysis.ts::fixedBidDocumentFormat\` | Prompt 要求 JSON，但无独立 IR、表格 schema 或编译入口 |
| 目录树已有持久化 | \`server/src/technical-plan/store.ts::saveOutlineData\` | 写入 \`TechnicalPlanOutlineNode\` |
| 全局事实是事实组 | \`global-facts-generation.ts\`、\`TechnicalPlanGlobalFactGroup\` | 有内容和降级校验，缺少字段级来源 |
| 正文按 nodeId 关联 | \`content-generation.ts\`、\`TechnicalPlanContentSection/Plan\` | 章节独立生成、重试、预算和保存 |
| Word 由程序构建 | \`server/src/export/docxBuilder.ts::buildDocxResult\` | Markdown/HTML 转 Paragraph/Table/ImageRun |
| 当前只有一个 Word section | \`buildDocxResult()\` | \`Document({ sections: [{ ... }] })\` 只生成一个 section |
| 模板是样式配置 | \`ExportTemplate\`、\`docxStyleImport.ts\` | 可保存 JSON 和有限 DOCX 样式导入，不是完整文档组件模板 |
| Agent 不是主流程 | \`server/src/index.ts\`、\`contentGenerationHelpers.ts::shouldUseAgentForMessages\` | 默认 Pi；常规正文函数当前返回 false，走普通 aiService |

### 1.2 非目标

本阶段不建议：

- 重写 \`bid-analysis\`；
- 重写 \`outline-generation\`；
- 重写 \`global-facts-generation\`；
- 重写 \`content-generation\`；
- 用一个新 Agent 取代现有模型服务；
- 引入微服务、消息队列或向量数据库；
- 让模型直接生成底层 OOXML；
- 把 \`fixedBidDocumentFormat\` 继续扩大成一个无法校验的自由 JSON；
- 把商务标、技术标和报价标全部硬编码成固定类型。

## 2. 目标架构

### 2.1 模块划分

| 模块 | 类型 | 职责 | 输入 | 输出 | 与现有代码的关系 |
|---|---|---|---|---|---|
| Structure Evidence Adapter | [B] 深模块 | 将 Markdown、解析器证据、表格和页码统一成来源片段 | \`TechnicalPlanMeta\`、工作区文件、解析结果 | EvidenceDocument | 复用 \`document/parser.ts\`，不改普通解析接口 |
| Bid Structure Extractor | [B] 深模块 | 从证据片段提取投标文件部分、节点、表单、表格和递交策略 | EvidenceDocument + 现有 bid-analysis 结果 | Draft BidDocumentIR | 复用 \`aiService\` 和 Prompt Catalog |
| IR Normalizer/Validator | [B] 深模块 | 版本化、默认值、ID、引用完整性和状态机校验 | Draft IR | Normalized IR + issues | 新 seam，供前后端和编译器共用 |
| Bid Document Repository | [B] Adapter | 保存 IR、版本、证据、确认状态和导出快照 | Normalized IR | DB records | 新增 Prisma 逻辑；不改 TechnicalPlan 表语义 |
| Template Resolver | [B] 深模块 | 系统模板/企业模板/动态解析模板匹配和冲突处理 | IR + ExportTemplate + 项目特征 | ResolvedTemplate | 复用 \`ExportTemplate\` 作为样式来源 |
| Data Binding Resolver | [B] 深模块 | 将 global facts、TechnicalPlan、企业资料和用户值绑定到字段 | IR fields + data sources | BindingPlan + candidates | 复用 \`TechnicalPlanGlobalFactGroup\`、\`KnowledgeItem\`、\`AssetItem\`、\`PersonnelProfile\` |
| Document Compiler | [B] 深模块 | 将 IR 编译成一个或多个输出文档 | Confirmed IR + BindingPlan + content | OutputArtifacts | 复用 \`docxBuilder.ts\` 的底层渲染函数 |
| DOCX Section Adapter | [B] Adapter | 将业务 DocumentPart 映射到 Word section、header/footer/page setup | StyleProfile + section nodes | docx section objects/OOXML | 先验证 \`docx\` 库，再决定 OOXML 补丁 |
| Validator | [B] 深模块 | 结构、字段、表格、样式、暗标和导出文件校验 | IR、绑定结果、DOCX/PDF | ValidationReport | 复用现有 warnings 和任务诊断模式 |
| Review UI | [B] 前端模块 | 结构树、证据、表单/表格编辑、确认和版本 | IR API | confirmed IR | 复用 React、React Query、现有 TechnicalPlan UI |
| Existing TechnicalPlan Adapter | [B] Adapter | 将目录节点正文接到 \`generated_content\` 节点 | \`TechnicalPlanOutlineNode\`、\`ContentSection\` | ContentReference | 不复制正文，保存引用 |

模块接口应尽量深：调用方只需要知道“解析、确认、绑定、编译、校验”这些少量接口，而不需要知道 OCR、Prompt、OOXML 或表格合并的内部细节。

### 2.2 目标架构图

~~~mermaid
flowchart LR
  UI[React Review and Export UI] --> API[Fastify Bid Document Routes]
  API --> TASK[TaskService]
  TASK --> PARSE[Bid Structure Extractor]
  TASK --> VALIDATE[IR Validator]
  TASK --> COMPILE[Document Compiler]
  PARSE --> EVIDENCE[Evidence Adapter]
  EVIDENCE --> LOCAL[Local Parser]
  EVIDENCE --> MINERU[MinerU Adapter]
  PARSE --> AI[Existing aiService]
  PARSE --> BID[Existing bid-analysis Results]
  VALIDATE --> REPO[BidDocument Repository]
  COMPILE --> BIND[Data Binding Resolver]
  BIND --> FACTS[Global Facts]
  BIND --> PLAN[TechnicalPlan]
  BIND --> KB[Knowledge and Enterprise Data]
  COMPILE --> TEMPLATE[Template Resolver]
  TEMPLATE --> EXPORTCFG[Existing ExportTemplate]
  COMPILE --> DOCX[Existing docxBuilder]
  DOCX --> OOXML[DOCX Sections and OOXML Adapter]
  OOXML --> FILES[DOCX/PDF Output Files]
  FILES --> FILECHECK[Structure and Visual Validator]
  FILECHECK --> REPORT[Validation Report]
  REPO --> DB[(PostgreSQL)]
  EVIDENCE --> FS[Project and Evidence Files]
~~~

### 2.3 数据流图

~~~mermaid
flowchart TD
  A[Uploaded tender files] --> B[Existing parseDocument]
  B --> C[Markdown and parser metadata]
  C --> D[EvidenceDocument with source spans]
  D --> E[Existing bid-analysis tasks]
  E --> F[Draft BidDocumentIR]
  D --> F
  F --> G[User review and confirmation]
  G --> H[Confirmed BidDocumentIR version]
  H --> I[BindingPlan]
  I --> J[Filled nodes and unresolved fields]
  J --> K[Output Planner]
  K --> L1[Business DOCX]
  K --> L2[Technical DOCX]
  K --> L3[Price/Qualification files]
  L1 --> M[DOCX/PDF validation]
  L2 --> M
  L3 --> M
  M --> N[Export snapshot and report]
  TP[Existing TechnicalPlan content] --> I
  GF[Existing GlobalFact groups] --> I
  ENT[Enterprise/personnel/assets] --> I
~~~

## 3. BidDocumentIR 设计

### 3.1 设计决策

**推荐：新增 BidDocumentIR，并把它作为唯一的文档编排输入。**

理由：

1. \`fixedBidDocumentFormat\` 当前是字符串 JSON，无法表达来源、合并、字段状态和多输出。
2. \`TechnicalPlan\` 是技术方案工作区，不应承载商务表单和附件树。
3. \`ExportTemplate\` 是样式配置，不应变成招标结构数据库。
4. \`docxBuilder\` 应接收编译后的文档节点，而不是自己猜测招标结构。
5. 一个 IR 可以同时支持动态模板、企业模板和项目确认版本。

IR 只表达“应生成什么”和“来自哪里”；它不直接保存 DOCX XML。DOCX 是编译产物。

### 3.2 生命周期

~~~text
draft
→ parsed
→ normalized
→ pending_review
→ confirmed
→ compiling
→ compiled
→ validating
→ valid / invalid
→ superseded
~~~

规则：

- 只有 \`confirmed\` 版本可以正式编译；
- 重新解析生成新 draft，不覆盖已确认版本；
- 用户修改产生新版本；
- 导出快照锁定 IR、模板、事实和资料版本；
- 旧导出永远指向当时的版本。

### 3.3 TypeScript 类型定义

下面是建议放在新增模块 \`server/src/bid-document/types.ts\` 的核心类型。实际实现时可拆为多个文件，但外部接口应保持收敛。

~~~ts
export type BidDocumentStatus =
  | 'draft'
  | 'parsed'
  | 'normalized'
  | 'pending_review'
  | 'confirmed'
  | 'compiling'
  | 'compiled'
  | 'validating'
  | 'valid'
  | 'invalid'
  | 'superseded';

export type ReviewStatus = 'unreviewed' | 'pending' | 'confirmed' | 'rejected';
export type ConfidenceLevel = 'high' | 'medium' | 'low' | 'unknown';
export type SourceKind =
  | 'tender_markdown'
  | 'tender_source_file'
  | 'bid_analysis'
  | 'global_fact'
  | 'technical_plan'
  | 'knowledge_item'
  | 'enterprise_asset'
  | 'personnel'
  | 'user_input'
  | 'derived'
  | 'unknown';

export interface SourceRef {
  sourceId: string;
  documentId?: string;
  fileName?: string;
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

export type OutputMode = 'single_document' | 'multiple_documents' | 'tender_defined' | 'pending_review';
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

export interface OutputPolicy {
  outputMode: OutputMode;
  outputs: OutputTarget[];
  packagingRules: {
    zipRequired?: boolean;
    separateDirectories?: boolean;
    namingRules?: string[];
    encryptionRequired?: boolean;
    notes?: string[];
  };
  evidence: EvidenceRef;
  unresolved: string[];
}

export type DocumentPartType =
  | 'business'
  | 'technical'
  | 'price'
  | 'qualification'
  | 'appendix'
  | 'custom';

export interface BidDocumentPart {
  partId: string;
  type: DocumentPartType;
  name: string;
  order: number;
  required: boolean;
  nodeIds: string[];
  styleProfileId: string;
  outputIds: string[];
  evidence: EvidenceRef;
  reviewStatus: ReviewStatus;
  notes?: string[];
}

export type BidNodeType =
  | 'composite'
  | 'cover'
  | 'toc'
  | 'heading'
  | 'paragraph'
  | 'generated_content'
  | 'fixed_form'
  | 'fixed_table'
  | 'response_table'
  | 'attachment'
  | 'image'
  | 'signature'
  | 'seal'
  | 'page_break'
  | 'section_break'
  | 'custom';

export type GenerationMode =
  | 'fixed'
  | 'user_input'
  | 'data_binding'
  | 'technical_plan_reference'
  | 'ai_generate'
  | 'manual_review'
  | 'not_applicable';

export interface NodeRequirement {
  required: boolean;
  conditional?: string;
  emptyPolicy: 'error' | 'warning' | 'leave_blank' | 'omit';
  requiresUserConfirmation?: boolean;
}

export interface NodeBinding {
  fieldIds?: string[];
  sourceNodeId?: string;
  technicalPlanNodeId?: string;
  globalFactIds?: string[];
  knowledgeItemIds?: string[];
  assetIds?: string[];
  personnelIds?: string[];
  attachmentIds?: string[];
}

export interface BidDocumentNode {
  nodeId: string;
  type: BidNodeType;
  name: string;
  order: number;
  parentId?: string;
  childIds: string[];
  partId: string;
  source?: EvidenceRef;
  content?: string;
  contentRef?: {
    projectId: number;
    outlineNodeId: string;
    contentSectionId?: string;
    contentVersion?: number;
  };
  generationMode: GenerationMode;
  binding?: NodeBinding;
  requirement: NodeRequirement;
  styleProfileId?: string;
  tableId?: string;
  formId?: string;
  attachmentId?: string;
  validationRuleIds: string[];
  reviewStatus: ReviewStatus;
  status: 'draft' | 'ready' | 'missing_data' | 'confirmed' | 'error';
  metadata?: Record<string, unknown>;
}

export type FieldDataType =
  | 'string'
  | 'multiline'
  | 'number'
  | 'date'
  | 'boolean'
  | 'enum'
  | 'person'
  | 'organization'
  | 'money'
  | 'attachment'
  | 'list'
  | 'unknown';

export type ValueSourceKind =
  | 'enterprise_profile'
  | 'global_fact'
  | 'technical_plan'
  | 'personnel'
  | 'asset'
  | 'knowledge_item'
  | 'user_input'
  | 'derived'
  | 'tender_text'
  | 'model_output'
  | 'empty';

export interface FieldCandidate {
  candidateId: string;
  sourceKind: ValueSourceKind;
  sourceId?: string;
  value: unknown;
  displayValue: string;
  evidence?: EvidenceRef;
  validUntil?: string;
  conflictKey?: string;
}

export interface BidDocumentField {
  fieldId: string;
  label: string;
  dataType: FieldDataType;
  required: boolean;
  sourceKind?: ValueSourceKind;
  sourceField?: string;
  value?: unknown;
  displayValue?: string;
  candidates: FieldCandidate[];
  selectedCandidateId?: string;
  verificationRequired: boolean;
  reviewStatus: ReviewStatus;
  emptyPolicy: 'error' | 'warning' | 'leave_blank' | 'omit';
  evidence?: EvidenceRef;
  validationRuleIds: string[];
}

export interface TableCell {
  cellId: string;
  row: number;
  column: number;
  rowSpan: number;
  colSpan: number;
  text?: string;
  blocks?: Array<{ type: 'text' | 'image' | 'field'; value: string; fieldId?: string }>;
  fieldIds: string[];
  widthTwips?: number;
  heightTwips?: number;
  horizontalAlignment?: 'left' | 'center' | 'right' | 'both';
  verticalAlignment?: 'top' | 'center' | 'bottom';
  margins?: { top: number; right: number; bottom: number; left: number };
  borders?: Record<string, { style: string; size: number; color: string }>;
  background?: string;
  evidence?: EvidenceRef;
}

export interface BidDocumentTable {
  tableId: string;
  title?: string;
  rowCount: number;
  columnCount: number;
  cells: TableCell[];
  columnWidthsTwips?: number[];
  rowHeightsTwips?: number[];
  widthTwips?: number;
  layout: 'fixed' | 'autofit';
  repeatHeaderRows: number;
  allowRowBreak: boolean;
  keepTogether?: boolean;
  fieldIds: string[];
  protectedStructure: boolean;
  originalImagePath?: string;
  evidence: EvidenceRef;
  reviewStatus: ReviewStatus;
}

export interface BidDocumentForm {
  formId: string;
  title: string;
  fieldIds: string[];
  layoutNodeIds: string[];
  signatureNodeIds: string[];
  sealNodeIds: string[];
  protectedStructure: boolean;
  evidence: EvidenceRef;
  reviewStatus: ReviewStatus;
}

export interface StyleProfile {
  styleProfileId: string;
  name: string;
  extends?: string;
  page: {
    paperSize: 'a4' | 'a3' | 'a5' | 'b4' | 'b5' | 'letter' | 'legal' | '16k' | 'custom';
    customWidthMm?: number;
    customHeightMm?: number;
    orientation: 'portrait' | 'landscape';
    marginsCm: { top: number; right: number; bottom: number; left: number };
    headerDistanceCm?: number;
    footerDistanceCm?: number;
    sectionStart: 'continuous' | 'next_page' | 'even_page' | 'odd_page';
    firstPageDifferent?: boolean;
    oddEvenHeaders?: boolean;
  };
  font: {
    name: string;
    sizeHalfPt: number;
    color: string;
    bold?: boolean;
    italic?: boolean;
  };
  paragraph: {
    alignment: 'left' | 'center' | 'right' | 'both';
    lineSpacingMultiple?: number;
    firstLineIndentChars?: number;
    spaceBeforePt?: number;
    spaceAfterPt?: number;
  };
  heading?: Record<string, {
    font?: string;
    sizeHalfPt?: number;
    color?: string;
    bold?: boolean;
    italic?: boolean;
    alignment?: 'left' | 'center' | 'right' | 'both';
    pageBreakBefore?: boolean;
    numberingTemplate?: string;
  }>;
  table?: {
    borderWidth?: number;
    borderColor?: string;
    cellPaddingPt?: number;
    repeatHeader?: boolean;
  };
  header?: { enabled: boolean; text?: string; font?: string; sizeHalfPt?: number };
  footer?: { enabled: boolean; text?: string; font?: string; sizeHalfPt?: number };
  pageNumber?: { enabled: boolean; format?: string; start?: number };
  cover?: { enabled: boolean; centered?: boolean };
  toc?: { enabled: boolean; includeLevels?: number };
  darkMarkRules?: DarkMarkRules;
  overrides?: Record<string, unknown>;
}

export interface DarkMarkRules {
  forbidCover: boolean;
  forbidToc: boolean;
  forbidHeader: boolean;
  forbidFooter: boolean;
  forbidPageNumber: boolean;
  forbidBold: boolean;
  forbidItalic: boolean;
  forbidColorOtherThan?: string;
  forbiddenTerms: string[];
  forbiddenAssetIds: string[];
  forbiddenMetadataKeys: string[];
}

export interface ValidationRule {
  ruleId: string;
  kind: 'structure' | 'field' | 'table' | 'style' | 'dark_mark' | 'file';
  severity: 'error' | 'warning' | 'info';
  expression: string;
  message: string;
  appliesTo?: string[];
  evidence?: EvidenceRef;
}

export interface BidDocumentIR {
  schema: 'bid-document-ir';
  schemaVersion: '1.0.0';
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
  outputPolicy: OutputPolicy;
  parts: BidDocumentPart[];
  nodes: BidDocumentNode[];
  forms: BidDocumentForm[];
  tables: BidDocumentTable[];
  fields: BidDocumentField[];
  styleProfiles: StyleProfile[];
  assets: Array<{
    assetId: string;
    kind: 'source_image' | 'enterprise_file' | 'generated_image' | 'attachment';
    path?: string;
    fileId?: string;
    required: boolean;
    evidence?: EvidenceRef;
  }>;
  validationRules: ValidationRule[];
  unresolvedItems: Array<{
    id: string;
    message: string;
    severity: 'error' | 'warning';
    source?: EvidenceRef;
    resolved: boolean;
  }>;
  provenance: {
    parserLabel?: string;
    extractionRunId?: string;
    templateSource?: string;
    derivedFromVersion?: number;
  };
}
~~~

### 3.4 IR 不变量

IR Validator 必须强制：

1. \`documentId + version\` 唯一；
2. 所有 nodeId、partId、fieldId、tableId、formId 唯一；
3. \`parentId\` 不得形成环；
4. \`childIds\` 与 \`parentId\` 双向一致；
5. 每个 node 必须归属于一个 part；
6. 每个 output 的 partIds 必须存在；
7. \`rowSpan\`、\`colSpan\` 大于 0 且不越界；
8. protected table 的结构只能由用户确认版本修改；
9. \`confirmed\` IR 不允许存在未解决 error；
10. 每个 required 字段必须有值、候选确认或明确 emptyPolicy；
11. 所有引用的 styleProfile、validationRule、field、table、form 都存在；
12. source ref 至少包含一个可追溯标识，无法追溯时只能标记 unknown。

### 3.5 JSON Schema

下面的 Schema 是 Draft 2020-12 的核心可执行版本。实现时放在 \`server/src/bid-document/schema/bid-document-ir.schema.json\`，并使用现有项目已有的 Ajv 依赖校验。为支持向后扩展，节点的 \`metadata\` 和样式 \`overrides\` 保留扩展空间。

~~~json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://openbidkit.local/schema/bid-document-ir-1.0.0.json",
  "title": "BidDocumentIR",
  "type": "object",
  "required": [
    "schema", "schemaVersion", "documentId", "projectId", "version",
    "status", "metadata", "sourceDocuments", "outputPolicy", "parts",
    "nodes", "forms", "tables", "fields", "styleProfiles", "assets",
    "validationRules", "unresolvedItems", "provenance"
  ],
  "properties": {
    "schema": { "const": "bid-document-ir" },
    "schemaVersion": { "type": "string", "pattern": "^1\\.\\d+\\.\\d+$" },
    "documentId": { "type": "string", "minLength": 1 },
    "projectId": { "type": "integer", "minimum": 1 },
    "version": { "type": "integer", "minimum": 1 },
    "status": {
      "enum": [
        "draft", "parsed", "normalized", "pending_review",
        "confirmed", "compiling", "compiled", "validating",
        "valid", "invalid", "superseded"
      ]
    },
    "metadata": {
      "type": "object",
      "required": ["createdAt", "updatedAt"],
      "properties": {
        "projectName": { "type": "string" },
        "projectCode": { "type": "string" },
        "tenderTitle": { "type": "string" },
        "bidderName": { "type": "string" },
        "createdAt": { "type": "string", "format": "date-time" },
        "updatedAt": { "type": "string", "format": "date-time" },
        "createdBy": { "type": "integer", "minimum": 1 }
      },
      "additionalProperties": true
    },
    "sourceDocuments": {
      "type": "array",
      "items": { "$ref": "#/$defs/sourceRef" }
    },
    "outputPolicy": { "$ref": "#/$defs/outputPolicy" },
    "parts": {
      "type": "array",
      "items": { "$ref": "#/$defs/part" }
    },
    "nodes": {
      "type": "array",
      "items": { "$ref": "#/$defs/node" }
    },
    "forms": {
      "type": "array",
      "items": { "$ref": "#/$defs/form" }
    },
    "tables": {
      "type": "array",
      "items": { "$ref": "#/$defs/table" }
    },
    "fields": {
      "type": "array",
      "items": { "$ref": "#/$defs/field" }
    },
    "styleProfiles": {
      "type": "array",
      "items": { "$ref": "#/$defs/styleProfile" }
    },
    "assets": {
      "type": "array",
      "items": { "$ref": "#/$defs/asset" }
    },
    "validationRules": {
      "type": "array",
      "items": { "$ref": "#/$defs/validationRule" }
    },
    "unresolvedItems": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["id", "message", "severity", "resolved"],
        "properties": {
          "id": { "type": "string" },
          "message": { "type": "string" },
          "severity": { "enum": ["error", "warning"] },
          "source": { "$ref": "#/$defs/evidence" },
          "resolved": { "type": "boolean" }
        },
        "additionalProperties": true
      }
    },
    "provenance": {
      "type": "object",
      "properties": {
        "parserLabel": { "type": "string" },
        "extractionRunId": { "type": "string" },
        "templateSource": { "type": "string" },
        "derivedFromVersion": { "type": "integer", "minimum": 1 }
      },
      "additionalProperties": true
    }
  },
  "$defs": {
    "sourceRef": {
      "type": "object",
      "required": ["sourceId", "kind"],
      "properties": {
        "sourceId": { "type": "string", "minLength": 1 },
        "documentId": { "type": "string" },
        "fileName": { "type": "string" },
        "kind": {
          "enum": [
            "tender_markdown", "tender_source_file", "bid_analysis",
            "global_fact", "technical_plan", "knowledge_item",
            "enterprise_asset", "personnel", "user_input", "derived", "unknown"
          ]
        },
        "quote": { "type": "string" },
        "page": { "type": "integer", "minimum": 1 },
        "pageEnd": { "type": "integer", "minimum": 1 },
        "blockId": { "type": "string" },
        "markdownPath": { "type": "string" },
        "lineStart": { "type": "integer", "minimum": 1 },
        "lineEnd": { "type": "integer", "minimum": 1 },
        "bbox": {
          "type": "object",
          "required": ["x", "y", "width", "height"],
          "properties": {
            "x": { "type": "number", "minimum": 0 },
            "y": { "type": "number", "minimum": 0 },
            "width": { "type": "number", "minimum": 0 },
            "height": { "type": "number", "minimum": 0 }
          },
          "additionalProperties": false
        },
        "originalTableId": { "type": "string" },
        "parserLabel": { "type": "string" },
        "capturedAt": { "type": "string", "format": "date-time" }
      },
      "additionalProperties": true
    },
    "evidence": {
      "type": "object",
      "required": ["refs", "confidence", "reviewStatus"],
      "properties": {
        "refs": { "type": "array", "items": { "$ref": "#/$defs/sourceRef" } },
        "confidence": { "enum": ["high", "medium", "low", "unknown"] },
        "confidenceReason": { "type": "string" },
        "reviewStatus": { "enum": ["unreviewed", "pending", "confirmed", "rejected"] }
      },
      "additionalProperties": true
    },
    "outputPolicy": {
      "type": "object",
      "required": ["outputMode", "outputs", "packagingRules", "evidence", "unresolved"],
      "properties": {
        "outputMode": {
          "enum": ["single_document", "multiple_documents", "tender_defined", "pending_review"]
        },
        "outputs": { "type": "array", "items": { "$ref": "#/$defs/output" } },
        "packagingRules": {
          "type": "object",
          "properties": {
            "zipRequired": { "type": "boolean" },
            "separateDirectories": { "type": "boolean" },
            "namingRules": { "type": "array", "items": { "type": "string" } },
            "encryptionRequired": { "type": "boolean" },
            "notes": { "type": "array", "items": { "type": "string" } }
          },
          "additionalProperties": true
        },
        "evidence": { "$ref": "#/$defs/evidence" },
        "unresolved": { "type": "array", "items": { "type": "string" } }
      },
      "additionalProperties": true
    },
    "output": {
      "type": "object",
      "required": ["outputId", "fileNamePattern", "label", "partIds", "formats", "required", "order", "status"],
      "properties": {
        "outputId": { "type": "string" },
        "fileNamePattern": { "type": "string" },
        "label": { "type": "string" },
        "partIds": { "type": "array", "items": { "type": "string" } },
        "formats": { "type": "array", "items": { "enum": ["docx", "pdf", "zip", "source_docx", "unknown"] } },
        "required": { "type": "boolean" },
        "order": { "type": "integer", "minimum": 0 },
        "deliveryMethod": { "enum": ["upload", "email", "physical", "unknown"] },
        "packagingGroup": { "type": "string" },
        "styleProfileId": { "type": "string" },
        "status": { "enum": ["unreviewed", "pending", "confirmed", "rejected"] }
      },
      "additionalProperties": true
    },
    "part": {
      "type": "object",
      "required": ["partId", "type", "name", "order", "required", "nodeIds", "styleProfileId", "outputIds", "evidence", "reviewStatus"],
      "properties": {
        "partId": { "type": "string" },
        "type": { "enum": ["business", "technical", "price", "qualification", "appendix", "custom"] },
        "name": { "type": "string" },
        "order": { "type": "integer", "minimum": 0 },
        "required": { "type": "boolean" },
        "nodeIds": { "type": "array", "items": { "type": "string" } },
        "styleProfileId": { "type": "string" },
        "outputIds": { "type": "array", "items": { "type": "string" } },
        "evidence": { "$ref": "#/$defs/evidence" },
        "reviewStatus": { "enum": ["unreviewed", "pending", "confirmed", "rejected"] },
        "notes": { "type": "array", "items": { "type": "string" } }
      },
      "additionalProperties": true
    },
    "node": {
      "type": "object",
      "required": [
        "nodeId", "type", "name", "order", "childIds", "partId",
        "generationMode", "requirement", "validationRuleIds",
        "reviewStatus", "status"
      ],
      "properties": {
        "nodeId": { "type": "string" },
        "type": {
          "enum": [
            "composite", "cover", "toc", "heading", "paragraph",
            "generated_content", "fixed_form", "fixed_table",
            "response_table", "attachment", "image", "signature",
            "seal", "page_break", "section_break", "custom"
          ]
        },
        "name": { "type": "string" },
        "order": { "type": "integer", "minimum": 0 },
        "parentId": { "type": "string" },
        "childIds": { "type": "array", "items": { "type": "string" } },
        "partId": { "type": "string" },
        "source": { "$ref": "#/$defs/evidence" },
        "content": { "type": "string" },
        "contentRef": {
          "type": "object",
          "required": ["projectId", "outlineNodeId"],
          "properties": {
            "projectId": { "type": "integer", "minimum": 1 },
            "outlineNodeId": { "type": "string" },
            "contentSectionId": { "type": "string" },
            "contentVersion": { "type": "integer", "minimum": 1 }
          },
          "additionalProperties": true
        },
        "generationMode": {
          "enum": ["fixed", "user_input", "data_binding", "technical_plan_reference", "ai_generate", "manual_review", "not_applicable"]
        },
        "binding": { "$ref": "#/$defs/binding" },
        "requirement": { "$ref": "#/$defs/requirement" },
        "styleProfileId": { "type": "string" },
        "tableId": { "type": "string" },
        "formId": { "type": "string" },
        "attachmentId": { "type": "string" },
        "validationRuleIds": { "type": "array", "items": { "type": "string" } },
        "reviewStatus": { "enum": ["unreviewed", "pending", "confirmed", "rejected"] },
        "status": { "enum": ["draft", "ready", "missing_data", "confirmed", "error"] },
        "metadata": { "type": "object" }
      },
      "additionalProperties": true
    },
    "binding": {
      "type": "object",
      "properties": {
        "fieldIds": { "type": "array", "items": { "type": "string" } },
        "sourceNodeId": { "type": "string" },
        "technicalPlanNodeId": { "type": "string" },
        "globalFactIds": { "type": "array", "items": { "type": "string" } },
        "knowledgeItemIds": { "type": "array", "items": { "type": "string" } },
        "assetIds": { "type": "array", "items": { "type": "string" } },
        "personnelIds": { "type": "array", "items": { "type": "string" } },
        "attachmentIds": { "type": "array", "items": { "type": "string" } }
      },
      "additionalProperties": true
    },
    "requirement": {
      "type": "object",
      "required": ["required", "emptyPolicy"],
      "properties": {
        "required": { "type": "boolean" },
        "conditional": { "type": "string" },
        "emptyPolicy": { "enum": ["error", "warning", "leave_blank", "omit"] },
        "requiresUserConfirmation": { "type": "boolean" }
      },
      "additionalProperties": true
    },
    "field": {
      "type": "object",
      "required": ["fieldId", "label", "dataType", "required", "candidates", "verificationRequired", "reviewStatus", "emptyPolicy", "validationRuleIds"],
      "properties": {
        "fieldId": { "type": "string" },
        "label": { "type": "string" },
        "dataType": {
          "enum": ["string", "multiline", "number", "date", "boolean", "enum", "person", "organization", "money", "attachment", "list", "unknown"]
        },
        "required": { "type": "boolean" },
        "sourceKind": {
          "enum": ["enterprise_profile", "global_fact", "technical_plan", "personnel", "asset", "knowledge_item", "user_input", "derived", "tender_text", "model_output", "empty"]
        },
        "sourceField": { "type": "string" },
        "value": {},
        "displayValue": { "type": "string" },
        "candidates": { "type": "array", "items": { "$ref": "#/$defs/candidate" } },
        "selectedCandidateId": { "type": "string" },
        "verificationRequired": { "type": "boolean" },
        "reviewStatus": { "enum": ["unreviewed", "pending", "confirmed", "rejected"] },
        "emptyPolicy": { "enum": ["error", "warning", "leave_blank", "omit"] },
        "evidence": { "$ref": "#/$defs/evidence" },
        "validationRuleIds": { "type": "array", "items": { "type": "string" } }
      },
      "additionalProperties": true
    },
    "candidate": {
      "type": "object",
      "required": ["candidateId", "sourceKind", "value", "displayValue"],
      "properties": {
        "candidateId": { "type": "string" },
        "sourceKind": { "type": "string" },
        "sourceId": { "type": "string" },
        "value": {},
        "displayValue": { "type": "string" },
        "evidence": { "$ref": "#/$defs/evidence" },
        "validUntil": { "type": "string", "format": "date-time" },
        "conflictKey": { "type": "string" }
      },
      "additionalProperties": true
    },
    "form": {
      "type": "object",
      "required": ["formId", "title", "fieldIds", "layoutNodeIds", "signatureNodeIds", "sealNodeIds", "protectedStructure", "evidence", "reviewStatus"],
      "properties": {
        "formId": { "type": "string" },
        "title": { "type": "string" },
        "fieldIds": { "type": "array", "items": { "type": "string" } },
        "layoutNodeIds": { "type": "array", "items": { "type": "string" } },
        "signatureNodeIds": { "type": "array", "items": { "type": "string" } },
        "sealNodeIds": { "type": "array", "items": { "type": "string" } },
        "protectedStructure": { "type": "boolean" },
        "evidence": { "$ref": "#/$defs/evidence" },
        "reviewStatus": { "enum": ["unreviewed", "pending", "confirmed", "rejected"] }
      },
      "additionalProperties": true
    },
    "table": {
      "type": "object",
      "required": ["tableId", "rowCount", "columnCount", "cells", "layout", "repeatHeaderRows", "allowRowBreak", "fieldIds", "protectedStructure", "evidence", "reviewStatus"],
      "properties": {
        "tableId": { "type": "string" },
        "title": { "type": "string" },
        "rowCount": { "type": "integer", "minimum": 1 },
        "columnCount": { "type": "integer", "minimum": 1 },
        "cells": { "type": "array", "items": { "$ref": "#/$defs/cell" } },
        "columnWidthsTwips": { "type": "array", "items": { "type": "integer", "minimum": 0 } },
        "rowHeightsTwips": { "type": "array", "items": { "type": "integer", "minimum": 0 } },
        "widthTwips": { "type": "integer", "minimum": 0 },
        "layout": { "enum": ["fixed", "autofit"] },
        "repeatHeaderRows": { "type": "integer", "minimum": 0 },
        "allowRowBreak": { "type": "boolean" },
        "keepTogether": { "type": "boolean" },
        "fieldIds": { "type": "array", "items": { "type": "string" } },
        "protectedStructure": { "type": "boolean" },
        "originalImagePath": { "type": "string" },
        "evidence": { "$ref": "#/$defs/evidence" },
        "reviewStatus": { "enum": ["unreviewed", "pending", "confirmed", "rejected"] }
      },
      "additionalProperties": true
    },
    "cell": {
      "type": "object",
      "required": ["cellId", "row", "column", "rowSpan", "colSpan", "fieldIds"],
      "properties": {
        "cellId": { "type": "string" },
        "row": { "type": "integer", "minimum": 0 },
        "column": { "type": "integer", "minimum": 0 },
        "rowSpan": { "type": "integer", "minimum": 1 },
        "colSpan": { "type": "integer", "minimum": 1 },
        "text": { "type": "string" },
        "blocks": { "type": "array", "items": { "type": "object" } },
        "fieldIds": { "type": "array", "items": { "type": "string" } },
        "widthTwips": { "type": "integer", "minimum": 0 },
        "heightTwips": { "type": "integer", "minimum": 0 },
        "horizontalAlignment": { "enum": ["left", "center", "right", "both"] },
        "verticalAlignment": { "enum": ["top", "center", "bottom"] },
        "margins": { "type": "object" },
        "borders": { "type": "object" },
        "background": { "type": "string" },
        "evidence": { "$ref": "#/$defs/evidence" }
      },
      "additionalProperties": true
    },
    "styleProfile": {
      "type": "object",
      "required": ["styleProfileId", "name", "page", "font", "paragraph"],
      "properties": {
        "styleProfileId": { "type": "string" },
        "name": { "type": "string" },
        "extends": { "type": "string" },
        "page": { "type": "object" },
        "font": { "type": "object" },
        "paragraph": { "type": "object" },
        "heading": { "type": "object" },
        "table": { "type": "object" },
        "header": { "type": "object" },
        "footer": { "type": "object" },
        "pageNumber": { "type": "object" },
        "cover": { "type": "object" },
        "toc": { "type": "object" },
        "darkMarkRules": { "$ref": "#/$defs/darkMarkRules" },
        "overrides": { "type": "object" }
      },
      "additionalProperties": true
    },
    "darkMarkRules": {
      "type": "object",
      "required": ["forbidCover", "forbidToc", "forbidHeader", "forbidFooter", "forbidPageNumber", "forbidBold", "forbidItalic", "forbiddenTerms", "forbiddenAssetIds", "forbiddenMetadataKeys"],
      "properties": {
        "forbidCover": { "type": "boolean" },
        "forbidToc": { "type": "boolean" },
        "forbidHeader": { "type": "boolean" },
        "forbidFooter": { "type": "boolean" },
        "forbidPageNumber": { "type": "boolean" },
        "forbidBold": { "type": "boolean" },
        "forbidItalic": { "type": "boolean" },
        "forbidColorOtherThan": { "type": "string" },
        "forbiddenTerms": { "type": "array", "items": { "type": "string" } },
        "forbiddenAssetIds": { "type": "array", "items": { "type": "string" } },
        "forbiddenMetadataKeys": { "type": "array", "items": { "type": "string" } }
      },
      "additionalProperties": true
    },
    "asset": {
      "type": "object",
      "required": ["assetId", "kind", "required"],
      "properties": {
        "assetId": { "type": "string" },
        "kind": { "enum": ["source_image", "enterprise_file", "generated_image", "attachment"] },
        "path": { "type": "string" },
        "fileId": { "type": "string" },
        "required": { "type": "boolean" },
        "evidence": { "$ref": "#/$defs/evidence" }
      },
      "additionalProperties": true
    },
    "validationRule": {
      "type": "object",
      "required": ["ruleId", "kind", "severity", "expression", "message"],
      "properties": {
        "ruleId": { "type": "string" },
        "kind": { "enum": ["structure", "field", "table", "style", "dark_mark", "file"] },
        "severity": { "enum": ["error", "warning", "info"] },
        "expression": { "type": "string" },
        "message": { "type": "string" },
        "appliesTo": { "type": "array", "items": { "type": "string" } },
        "evidence": { "$ref": "#/$defs/evidence" }
      },
      "additionalProperties": true
    }
  },
  "additionalProperties": false
}
~~~

### 3.6 示例：商务标、技术标和多文件输出

以下是一个缩短但真实形状的示例。完整实例应通过 Schema 校验，不应由模型直接提交为最终版本。

~~~json
{
  "schema": "bid-document-ir",
  "schemaVersion": "1.0.0",
  "documentId": "bd-2026-0001",
  "projectId": 12,
  "version": 3,
  "status": "pending_review",
  "metadata": {
    "projectName": "某项目",
    "projectCode": "XM2026-0001",
    "tenderTitle": "服务采购项目",
    "bidderName": "待用户确认",
    "createdAt": "2026-11-10T12:00:00.000Z",
    "updatedAt": "2026-11-10T12:30:00.000Z"
  },
  "sourceDocuments": [
    {
      "sourceId": "tender-001",
      "documentId": "tender-001",
      "fileName": "招标文件.pdf",
      "kind": "tender_source_file",
      "parserLabel": "本地解析"
    }
  ],
  "outputPolicy": {
    "outputMode": "tender_defined",
    "outputs": [
      {
        "outputId": "business-docx",
        "fileNamePattern": "商务标_{projectCode}.docx",
        "label": "商务标",
        "partIds": ["business", "qualification"],
        "formats": ["docx", "pdf"],
        "required": true,
        "order": 1,
        "status": "pending"
      },
      {
        "outputId": "technical-docx",
        "fileNamePattern": "技术标_{projectCode}.docx",
        "label": "技术标",
        "partIds": ["technical"],
        "formats": ["docx", "pdf"],
        "required": true,
        "order": 2,
        "status": "pending"
      }
    ],
    "packagingRules": {
      "zipRequired": true,
      "separateDirectories": true,
      "namingRules": ["使用项目编号和文件部分名称"]
    },
    "evidence": {
      "refs": [],
      "confidence": "medium",
      "reviewStatus": "pending"
    },
    "unresolved": ["未确认技术标是否必须独立成册"]
  },
  "parts": [
    {
      "partId": "business",
      "type": "business",
      "name": "商务标",
      "order": 1,
      "required": true,
      "nodeIds": ["business-root"],
      "styleProfileId": "business-default",
      "outputIds": ["business-docx"],
      "evidence": { "refs": [], "confidence": "medium", "reviewStatus": "pending" }
    },
    {
      "partId": "technical",
      "type": "technical",
      "name": "技术标",
      "order": 2,
      "required": true,
      "nodeIds": ["technical-root"],
      "styleProfileId": "technical-dark",
      "outputIds": ["technical-docx"],
      "evidence": { "refs": [], "confidence": "high", "reviewStatus": "confirmed" }
    },
    {
      "partId": "qualification",
      "type": "qualification",
      "name": "资格证明材料",
      "order": 3,
      "required": true,
      "nodeIds": ["qualification-root"],
      "styleProfileId": "business-default",
      "outputIds": ["business-docx"],
      "evidence": { "refs": [], "confidence": "high", "reviewStatus": "confirmed" }
    }
  ],
  "nodes": [
    {
      "nodeId": "business-root",
      "type": "composite",
      "name": "商务标",
      "order": 0,
      "childIds": ["bid-letter", "opening-table"],
      "partId": "business",
      "generationMode": "fixed",
      "requirement": { "required": true, "emptyPolicy": "error" },
      "validationRuleIds": ["required-business-nodes"],
      "reviewStatus": "confirmed",
      "status": "confirmed"
    },
    {
      "nodeId": "bid-letter",
      "type": "fixed_form",
      "name": "投标函",
      "order": 0,
      "parentId": "business-root",
      "childIds": [],
      "partId": "business",
      "generationMode": "data_binding",
      "formId": "bid-letter-form",
      "styleProfileId": "business-default",
      "requirement": { "required": true, "emptyPolicy": "error", "requiresUserConfirmation": true },
      "validationRuleIds": ["bid-letter-required-fields"],
      "reviewStatus": "confirmed",
      "status": "ready"
    },
    {
      "nodeId": "opening-table",
      "type": "fixed_table",
      "name": "开标一览表",
      "order": 1,
      "parentId": "business-root",
      "childIds": [],
      "partId": "business",
      "generationMode": "data_binding",
      "tableId": "opening-table-1",
      "styleProfileId": "business-default",
      "requirement": { "required": true, "emptyPolicy": "error", "requiresUserConfirmation": true },
      "validationRuleIds": ["opening-table-required-fields"],
      "reviewStatus": "confirmed",
      "status": "missing_data"
    },
    {
      "nodeId": "technical-root",
      "type": "composite",
      "name": "技术标",
      "order": 0,
      "childIds": ["technical-plan-reference"],
      "partId": "technical",
      "generationMode": "technical_plan_reference",
      "requirement": { "required": true, "emptyPolicy": "error" },
      "validationRuleIds": ["dark-mark-no-identity"],
      "reviewStatus": "confirmed",
      "status": "ready"
    },
    {
      "nodeId": "technical-plan-reference",
      "type": "generated_content",
      "name": "技术方案正文",
      "order": 0,
      "parentId": "technical-root",
      "childIds": [],
      "partId": "technical",
      "generationMode": "technical_plan_reference",
      "contentRef": {
        "projectId": 12,
        "outlineNodeId": "1.1",
        "contentSectionId": "1.1",
        "contentVersion": 2
      },
      "styleProfileId": "technical-dark",
      "requirement": { "required": true, "emptyPolicy": "error" },
      "validationRuleIds": ["dark-mark-no-identity"],
      "reviewStatus": "confirmed",
      "status": "ready"
    }
  ],
  "forms": [],
  "tables": [],
  "fields": [],
  "styleProfiles": [],
  "assets": [],
  "validationRules": [],
  "unresolvedItems": [],
  "provenance": {
    "parserLabel": "本地解析",
    "extractionRunId": "extract-001",
    "templateSource": "dynamic"
  }
}
~~~

固定表单、复杂表格、暗标样式和完整多输出实例应作为真实文件 fixture 存入测试目录；正文中的示例只说明接口形状。

## 4. 解析和证据设计

### 4.1 现有解析能力与新增适配

[A] \`server/src/document/parser.ts\` 当前统一输出 Markdown、hash、chars、parserLabel。  
[A] \`server/src/document/doc2markdown/convert.mjs\` 能处理 PDF、DOCX、旧 Office 和 Excel，并在部分 PDF 路径识别 Markdown 表格。  
[A] \`server/src/document/mineru.ts\` 能调用 MinerU 并读取 \`full.md\` 和图片。  
[B] Document Structure Parser 需要把这些结果包装为 EvidenceDocument：

~~~ts
interface EvidenceDocument {
  documentId: string;
  projectId: number;
  fileName: string;
  parserLabel: string;
  markdownPath?: string;
  markdown: string;
  pages?: Array<{
    page: number;
    text: string;
    imagePath?: string;
    blocks: Array<{
      blockId: string;
      type: 'heading' | 'paragraph' | 'table' | 'image' | 'unknown';
      text?: string;
      lineStart?: number;
      lineEnd?: number;
      bbox?: { x: number; y: number; width: number; height: number };
      tableId?: string;
    }>;
  }>;
  tables: Array<{
    tableId: string;
    page?: number;
    source: 'local' | 'mineru' | 'markdown';
    cells: Array<{
      row: number;
      column: number;
      rowSpan?: number;
      colSpan?: number;
      text: string;
      bbox?: { x: number; y: number; width: number; height: number };
    }>;
    imagePath?: string;
  }>;
  limitations: string[];
}
~~~

页码、bbox、rowSpan 和截图不是当前 \`ParseDocumentResult\` 的稳定输出，需要新增适配或技术验证。不能把模型生成的页码当作事实。

### 4.2 解析任务拆分

保留现有 \`bid-analysis\` 任务，新增一个结构解析任务族，不把所有内容塞进单一 Prompt：

| 任务 | 复用 | 输出 |
|---|---|---|
| 基本项目信息 | 现有 projectOverview/projectInfo | Existing BidAnalysis result + evidence links |
| 资格要求 | 现有 qualificationReview/complianceCheck | Requirement groups |
| 技术评分 | 现有 techRequirements/businessScoring/evaluationBid | Requirement groups |
| 文件组成 | 现有 responseFileRequirements + 新结构 Prompt | Part candidates |
| 固定表单 | 新增 fixed_form extraction | Form candidates |
| 固定表格 | 新增 fixed_table extraction | Table candidates |
| 格式规范 | 现有 responseFormatRules 扩展 | StyleRule candidates |
| 商务/技术/暗标 | 新增 style scope extraction | StyleProfile candidates |
| 输出方式 | 新增 delivery/output extraction | OutputPolicy candidate |
| 签字/盖章 | responseFileRequirements + fixed_form | signature/seal nodes |
| 附件 | responseFileRequirements + asset matching | Attachment candidates |

执行关系：

~~~mermaid
flowchart TD
  A[EvidenceDocument] --> B1[Existing bid-analysis]
  A --> B2[File composition extraction]
  A --> B3[Form extraction]
  A --> B4[Table extraction]
  A --> B5[Style and delivery extraction]
  B1 --> C[Candidate merger]
  B2 --> C
  B3 --> C
  B4 --> C
  B5 --> C
  C --> D[IR normalizer]
  D --> E[IR validator]
  E --> F[Review UI]
~~~

独立候选提取可以按文本模型并发；候选合并、ID 生成和冲突检测按顺序执行。表格识别失败时必须保存原始截图/文本证据，生成 unresolved item，不得伪造结构。

### 4.3 置信度

当前没有可靠的模型校准置信度机制。推荐：

- 默认 \`confidence: "unknown"\`；
- 规则匹配、结构重复确认、页码/表格证据齐全时由程序提升到 \`high/medium/low\`；
- 模型只能返回 \`confidenceReason\` 或等级候选，不能自由输出 0.96 这种未经校准的数值；
- 用户确认后 \`reviewStatus=confirmed\`，这不等同于模型置信度。

### 4.4 PDF 表格保留策略

推荐采用三层证据：

1. **结构层**：解析器能提供 row/column/rowSpan/colSpan 时写入 Table IR；
2. **视觉层**：总是保留原始页或表格截图路径；
3. **人工层**：结构不完整时在 Review UI 提供行列、合并/拆分、列宽编辑。

明确限制：

- 当前本地解析结果主要是 Markdown/文本；
- 当前 MinerU 代码只读取 \`full.md\` 和图片；
- 不能确认现有路径稳定提供页坐标、合并单元格和表格截图；
- 必须先做真实 PDF/DOCX fixture 实验；
- 在实验完成前，不能承诺“原始表格保真”。

## 5. 模板管理

### 5.1 四种模板分离

必须分开：

1. **结构模板**：parts、nodes、forms、tables、fields、output policy；
2. **内容模板**：固定文本、表单说明、章节提示和响应文本；
3. **样式模板**：StyleProfile；
4. **物理 DOCX 模板**：用户上传的 DOCX 文件，可作为样式/资产参考，不等于完整结构。

现有 \`ExportTemplate.config\` 是样式模板的主要实现。不要把它扩展成整个 BidDocumentIR。

### 5.2 模板来源和优先级

建议类型：

- \`dynamic_tender\`：本项目从招标文件生成；
- \`project_snapshot\`：项目确认后的不可变快照；
- \`enterprise\`：企业自定义；
- \`system\`：系统预置；
- \`industry\`：行业辅助；
- \`region\`：地区辅助。

匹配只提供候选，不得覆盖招标证据。

规则优先级：

~~~text
当前招标文件明确规则
→ 用户已确认的项目规则
→ 项目绑定模板
→ 企业模板
→ 系统/行业模板
→ 系统默认
~~~

出现冲突时保存 Conflict issue，并要求用户确认；不能静默覆盖。

### 5.3 版本

建议：

- \`BidDocument\` 是逻辑文档；
- \`BidDocumentVersion\` 是不可变 IR 快照；
- 模板库版本变化不修改历史项目版本；
- 导出记录保存 IR version、template version、style profile hash、data snapshot hash；
- 已输出文档永远可回溯到对应快照。

## 6. 企业资料和字段映射

### 6.1 复用现有数据

[A] 现有：

- \`AssetItem\`：工具/公司/人员资产文件；
- \`PersonnelProfile\`、\`PersonnelCertificate\`：人员和证书；
- \`KnowledgeItem\`：企业知识条目；
- \`TechnicalPlanGlobalFactGroup\`：项目事实；
- \`Project.bidderName\`、\`subjectReplacements\`：项目级投标主体信息。

[B] 缺少：

- 企业基本信息强类型表；
- 法定代表人/统一社会信用代码字段；
- 业绩和设备实体；
- 固定表字段到资料源的映射；
- 资料有效期和候选冲突的统一接口。

第一阶段不建议把所有资料重做成新库。先建立 DataSource Adapter：

~~~ts
interface DataSourceAdapter {
  getCandidates(field: BidDocumentField, context: BindingContext): Promise<FieldCandidate[]>;
}
~~~

适配器可以读取现有 Project、GlobalFact、KnowledgeItem、AssetItem、PersonnelProfile。只有稳定出现的关键字段，才在后续增加结构化企业字段。

### 6.2 绑定规则

~~~text
识别字段
→ 根据 field dataType/label/source hint 查询候选
→ 去重、有效期和项目归属检查
→ 生成 FieldCandidate[]
→ 0 个候选：missing
→ 1 个高质量候选：仍需按字段风险决定是否确认
→ 多个候选：conflict/pending
→ 用户选择并确认
→ 编译器读取 selectedCandidateId
~~~

禁止模型直接生成关键企业数据。以下字段必须来自用户输入或已确认数据：

- 企业名称；
- 统一社会信用代码；
- 法定代表人；
- 人员姓名和证书；
- 资质等级；
- 业绩编号；
- 投标报价；
- 联系方式；
- 银行账户。

### 6.3 附件

附件映射使用 \`assetId/fileId\`，每个附件需要：

- source library；
- expiryDate；
- required；
- selected/confirmed；
- outputId；
- order；
- insertionMode：\`embed\`、\`append\`、\`reference\`；
- evidence。

过期或缺失附件生成 error/warning，不自动替换为相似材料。

## 7. 现有工作流改造

### 7.1 上传和解析

[A] 保留：

- \`POST /technical-plan/import-tender-document\`；
- \`collectParsedImports\`；
- \`parseDocument\`；
- MinerU/local fallback；
- \`TechnicalPlanMeta\` 中原始 Markdown 路径。

[B] 增加：

- Evidence extraction task；
- 页/块/表格证据文件；
- 解析限制记录；
- 不改变旧 \`ParseDocumentResult\`，通过 Adapter 扩展；
- 原始文件 hash 作为证据版本依据。

### 7.2 bid-analysis

[A] 继续执行原有 required 任务和用户选择任务。  
[B] 新增结构抽取任务族，输出候选 IR，不直接改写 TechnicalPlan 的旧字段。  
[B] \`responseFileRequirements\`、\`responseFormatRules\`、\`fixedBidDocumentFormat\` 仍保留兼容输出，同时新增 Normalizer 将其转换为 IR candidates。

建议调用关系：

~~~text
startBidAnalysis
→ existing bid-analysis
→ startBidDocumentStructureExtraction（可由用户触发或在响应文件要求完成后触发）
→ candidate merge
→ IR normalize
→ save draft version
~~~

解析任务可并发；候选合并和版本保存顺序执行。Agent 不作为结构事实的唯一来源，必要时可以用于跨文件多步补漏，但仍必须进入 IR Validator 和用户确认。

### 7.3 目录与 TechnicalPlan

不让 BidDocument 覆盖技术方案目录。

推荐引用关系：

~~~text
BidDocumentIR
└── technical part
    └── generated_content node
        └── contentRef.projectId
        └── contentRef.outlineNodeId
            └── TechnicalPlanOutlineNode
                └── TechnicalPlanContentSection
~~~

编译时读取最新 confirmed content version；若正文在 IR 确认后变化，导出前生成 stale warning，要求重新确认或接受当前正文版本。

### 7.4 全局事实

保留现有 global-facts-generation。新增 FieldCandidate 适配，不另建第二套“事实生成系统”。

建议：

- GlobalFactGroup 仍是事实生成结果；
- FieldCandidate 保存事实来源 \`global_fact\` 和 group id；
- 需要字段级来源时在 BindingPlan/IR 中记录；
- 冲突由 Data Binding Resolver 处理；
- 用户确认后才可填入 protected fixed field。

### 7.5 正文

保留 content-generation。IR 的 \`generated_content\` 节点只保存引用，不复制全文：

~~~ts
contentRef: {
  projectId,
  outlineNodeId,
  contentSectionId,
  contentVersion
}
~~~

这样支持：

- 章节重新生成；
- 字数控制继续由现有 runner 负责；
- 固定表格节点不被正文处理器删除；
- 文档编译器读取确认的正文版本；
- 旧技术方案导出保持兼容。

### 7.6 表格保护

现有 \`removeTablesBeforeIllustration()\` 只能对技术方案的普通内容表格生效。改造时必须增加上下文：

- \`content table\`：可按现有策略处理；
- \`fixed_table\`：禁止删除；
- \`response_table\`：只能按字段绑定填充；
- \`source_table\`：只读证据；
- \`manual_table\`：用户确认后可改。

不要让 Markdown 正文清理函数接触 IR 的 fixed_form/fixed_table。

### 7.7 新旧工作流

~~~mermaid
flowchart TD
  A[上传招标文件] --> B[现有 parseDocument]
  B --> C[现有 bid-analysis]
  C --> D{是否需要投标文件结构}
  D -- 否 --> E[继续原技术方案流程]
  D -- 是 --> F[Evidence Adapter]
  F --> G1[文件组成]
  F --> G2[固定表单]
  F --> G3[固定表格]
  F --> G4[格式/递交/暗标规则]
  G1 --> H[Candidate Merger]
  G2 --> H
  G3 --> H
  G4 --> H
  H --> I[IR Normalize and Validate]
  I --> J[用户确认]
  J --> K[BidDocument Version]
  K --> L[绑定事实/企业/人员/附件]
  L --> M[技术方案引用]
  M --> N[Output Planner]
  N --> O[Document Compiler]
  O --> P[DOCX/PDF]
  P --> Q[结构/字段/格式/视觉校验]
  Q --> R[导出报告]
  E --> S[现有 outline/global facts/content/export]
~~~

## 8. Word 编译引擎

### 8.1 现有技术评估

[A] 可直接复用：

- \`server/src/export/docxBuilder.ts\`；
- \`markdownToDocxBlocks\`、\`htmlToDocxBlocks\`；
- \`htmlTableToDocx\`；
- 图片、Mermaid、列表、标题、页眉页脚和全局样式；
- \`ExportTemplate.config\`；
- \`docx\` npm 包；
- \`exportWordToBuffer\` 和 \`POST /export/word\` 的 HTTP 下载模式。

[B] 需要扩展：

- 输入由 \`ExportWordPayload.outline\` 扩展为编译后的 output plan；
- Node Compiler；
- Form Renderer；
- Fixed Table Renderer；
- Attachment Renderer；
- 多 output；
- section properties；
- 导出快照和校验报告。

[C] 需要技术验证：

- 当前 \`docx\` 版本对多 section、header/footer reference、连续分节、奇偶页的完整支持；
- 能否可靠设置 \`w:tblHeader\`、\`w:cantSplit\`、\`w:vMerge\`、\`w:gridSpan\`；
- DOCX 转 PDF 的生产工具和分页一致性。

### 8.2 推荐编译接口

推荐新增深模块接口：

~~~ts
interface DocumentCompiler {
  compile(input: CompileRequest): Promise<CompileResult>;
}

interface CompileRequest {
  ir: BidDocumentIR;
  outputId: string;
  data: ResolvedBindingSnapshot;
  templates: ResolvedTemplate;
  options?: { emitSourceDocx?: boolean };
}

interface CompileResult {
  outputId: string;
  files: Array<{
    artifactId: string;
    format: 'docx' | 'pdf' | 'zip';
    filePath: string;
    sha256: string;
    bytes: number;
  }>;
  warnings: string[];
  renderTrace: Array<{
    nodeId: string;
    outputArtifactId: string;
    sourceRefs: string[];
  }>;
}
~~~

内部实现可拆成：

~~~text
DocumentCompiler
→ OutputPlanner
→ PartCompiler
→ SectionCompiler
→ NodeCompiler
   → TextRenderer
   → FormRenderer
   → TableRenderer
   → AttachmentRenderer
   → ImageRenderer
→ StyleResolver
→ Existing docxBuilder primitives
→ ArtifactWriter
~~~

调用方只知道 \`compile()\`，不直接调用每种 Renderer。这是主要 seam，方便测试和未来替换 PDF 适配器。

### 8.3 节点渲染

| 节点 | 输入 | 输出 |
|---|---|---|
| cover | node + StyleProfile + project metadata | Paragraph/Image/section blocks |
| toc | confirmed headings + toc style | TOC field 或静态目录 |
| heading | title + numbering + style | Paragraph |
| paragraph | fixed content | Paragraph blocks |
| generated_content | contentRef + content snapshot | existing Markdown blocks |
| fixed_form | Form IR + field values | paragraphs/tables/signature placeholders |
| fixed_table | Table IR + field values | Table |
| response_table | response rows + mapping | Table |
| attachment | asset/attachment | image/appendix blocks |
| signature/seal | position policy + asset | placeholder/image/table cell |
| page_break | node | PageBreak |
| section_break | StyleProfile.page | section properties |
| composite | child nodes | concatenated blocks |

### 8.4 Word Section 设计

业务 \`DocumentPart\` 与 Word \`Section\` 不等价：

- 一个 Business Part 可以包含多个 Word Sections；
- 一个 Word Section 不能跨两个输出文件；
- Section 的 page setup/header/footer 由 StyleProfile 解析；
- Node \`section_break\` 决定连续或下一页分节；
- output planner 决定文档文件边界。

推荐先用 \`docx\` 包创建 sections。若真实 fixture 验证发现能力不足，仅在 \`server/src/export/ooxml\` 增加最小 OOXML adapter，处理：

- \`w:sectPr\`；
- \`w:pgSz\`；
- \`w:pgMar\`；
- \`w:headerReference\`；
- \`w:footerReference\`；
- \`w:titlePg\`；
- \`w:evenAndOddHeaders\`；
- \`w:pgNumType\`。

不建议更换整个 DOCX 库。更换库会破坏现有 Markdown、图片、Mermaid、样式和测试资产，且不能自动解决原始 PDF 结构问题。

### 8.5 表格编译

Table IR 到 DOCX 的映射：

| IR | OOXML/docx |
|---|---|
| row/column | TableRow/TableCell |
| rowSpan | w:vMerge |
| colSpan | w:gridSpan/columnSpan |
| widthTwips | table grid/cell width |
| repeatHeaderRows | w:tblHeader |
| allowRowBreak=false | w:cantSplit |
| verticalAlignment | w:vAlign |
| borders | w:tcBorders |
| margins | w:tcMar |
| background | w:shd |
| protectedStructure | compile-time structure check |

表格编译前必须检查：

- cell 覆盖矩阵没有空洞或重叠；
- rowSpan/colSpan 不越界；
- columnWidths 总和与表格宽度一致；
- 保护表格只允许修改 field blocks；
- 签字/盖章 cell 有明确尺寸或 placeholder policy。

跨页和视觉效果必须通过真实 DOCX/PDF fixture 验证；静态类型不能证明分页正确。

### 8.6 A/B/C/D 方案比较

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| A 程序直接构建 DOCX | 可控、与现有 docxBuilder 一致、易测试 | 复杂招标原表需要 IR | **推荐为主方案** |
| B 物理 DOCX 模板变量填充 | 对企业固定模板友好 | 难以动态表格、分节和多输出；当前只导入样式子集 | 作为样式/企业模板适配器 |
| C 保留原始表格填充 | 对固定表保真 | PDF/图片不一定有可编辑结构；需要结构人工确认 | 作为 fixed_table IR 的输入模式 |
| D 混合 | 灵活，能覆盖动态和企业模板 | 编译规则较复杂 | **推荐最终采用 A+D；B/C 作为适配模式** |

推荐：

- 招标动态结构：A；
- 企业已有 DOCX 样式：B 只提取/继承样式；
- 可识别的固定表格：C 转 Table IR 再用 A 编译；
- 无法识别的复杂表格：保留截图/附件并要求人工重建。

## 9. 样式系统与技术暗标

### 9.1 StyleProfile

IR 的 \`StyleProfile\` 覆盖现有 \`ExportFormatConfig\`，但不替换它。建议增加转换器：

~~~text
Existing ExportTemplate.config
→ ExportFormatAdapter
→ default StyleProfile
→ part/section/node overrides
~~~

继承优先级：

~~~text
招标文件明确局部规则
→ 用户确认的节点/section 规则
→ DocumentPart 规则
→ Project StyleProfile
→ Existing ExportTemplate
→ 系统默认
~~~

合并时保留冲突：

~~~ts
interface StyleConflict {
  path: string;
  values: Array<{ source: string; value: unknown; evidence?: EvidenceRef }>;
  severity: 'error' | 'warning';
  resolution: 'pending' | 'selected' | 'merged';
}
~~~

### 9.2 暗标配置

暗标不是代码常量，而是 StyleProfile.darkMarkRules。示例：

~~~json
{
  "styleProfileId": "technical-dark",
  "name": "技术暗标",
  "page": {
    "paperSize": "a4",
    "orientation": "portrait",
    "marginsCm": { "top": 2.5, "right": 2.5, "bottom": 2.5, "left": 2.5 },
    "sectionStart": "next_page"
  },
  "font": { "name": "宋体", "sizeHalfPt": 24, "color": "000000" },
  "paragraph": {
    "alignment": "both",
    "lineSpacingMultiple": 1.5,
    "firstLineIndentChars": 2
  },
  "header": { "enabled": false },
  "footer": { "enabled": false },
  "pageNumber": { "enabled": false },
  "darkMarkRules": {
    "forbidCover": true,
    "forbidToc": true,
    "forbidHeader": true,
    "forbidFooter": true,
    "forbidPageNumber": true,
    "forbidBold": false,
    "forbidItalic": true,
    "forbidColorOtherThan": "000000",
    "forbiddenTerms": ["公司名称", "联系人", "联系电话"],
    "forbiddenAssetIds": ["company-logo"],
    "forbiddenMetadataKeys": ["author", "company"]
  }
}
~~~

### 9.3 暗标校验等级

[A 可自动确定]：

- IR 中存在 cover/toc/header/footer/page-number；
- StyleProfile 显式设置违规；
- 文本包含禁用企业词；
- DOCX core properties 包含禁用 metadata；
- run 的字体、颜色、粗体/斜体与规则冲突。

[B 可新增但依赖渲染]：

- PDF 页面是否有页眉/页脚；
- 图片是否包含企业 logo；
- OCR 识别企业名称/人员名。

[C 必须人工确认]：

- 图表是否构成身份识别；
- 图片中的隐含企业特征；
- 招标方对某些术语是否判定为身份信息。

## 10. 文档校验系统

### 10.1 校验层

~~~text
IR Validator
→ 结构、引用、版本、节点和字段

Binding Validator
→ 必填、来源、有效期、冲突和用户确认

Table Validator
→ 行列、合并、保护结构、签章和空单元格

Style Validator
→ StyleProfile 合并、section 属性、暗标规则

DOCX Structural Validator
→ zip/XML、sections、headers、footers、tables、numbering

PDF/Visual Validator
→ 页数、渲染、溢出、图片和视觉风险
~~~

### 10.2 校验结果

~~~ts
interface ValidationReport {
  reportId: string;
  documentId: string;
  version: number;
  outputId?: string;
  status: 'passed' | 'failed' | 'warning';
  checks: Array<{
    checkId: string;
    kind: 'structure' | 'field' | 'table' | 'style' | 'dark_mark' | 'file' | 'visual';
    severity: 'error' | 'warning' | 'info';
    status: 'passed' | 'failed' | 'skipped' | 'unknown';
    message: string;
    nodeIds?: string[];
    fieldIds?: string[];
    evidence?: EvidenceRef;
    repairable: boolean;
  }>;
  limitations: string[];
  createdAt: string;
}
~~~

### 10.3 DOCX/PDF 检查

OOXML 可完成：

- zip 文件完整性；
- section 数量；
- page size/margins；
- header/footer references；
- page number fields；
- table grid/merge；
- required text/fields；
- core properties；
- 字体/字号/颜色的 XML 检查。

PDF/渲染必须完成：

- 页面数量；
- 页面空白；
- 表格溢出；
- 视觉分页；
- 图片/印章显示；
- OCR 暗标风险。

当前仓库没有稳定的生产 PDF 转换链，需 Phase 0 验证环境。LibreOffice 目前只在旧 Office 解析路径出现，不能假设它可用作导出校验。

## 11. 数据库设计

### 11.1 推荐逻辑实体

不建议把 IR 每个字段拆成大量表。推荐：

1. \`BidDocument\`：逻辑文档；
2. \`BidDocumentVersion\`：不可变 IR JSON 快照；
3. \`BidDocumentEvidence\`：来源和解析限制；
4. \`BidDocumentExport\`：导出快照和产物；
5. \`BidDocumentValidation\`：校验报告；
6. 可选 \`BidDocumentTemplate\`：独立结构模板库，后续再启用。

节点、字段、表格和样式先作为 \`irJson\` 内的版本化结构保存，避免第一阶段过早拆表。需要高频查询的字段通过索引列冗余。

### 11.2 Prisma 设计草案

以下是设计草案，不执行迁移；字段名称需按项目现有命名约定最终确认。

~~~prisma
model BidDocument {
  id             String   @id
  projectId      Int
  project        Project  @relation(fields: [projectId], references: [id], onDelete: Cascade)
  currentVersion Int      @default(1)
  status         String   @default("draft")
  title          String   @default("")
  createdById    Int?
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
  versions       BidDocumentVersion[]
  evidences      BidDocumentEvidence[]
  exports        BidDocumentExport[]
  validations    BidDocumentValidation[]

  @@index([projectId, updatedAt(sort: Desc)])
  @@index([status])
  @@map("bid_documents")
}

model BidDocumentVersion {
  id              String   @id
  bidDocumentId   String
  bidDocument     BidDocument @relation(fields: [bidDocumentId], references: [id], onDelete: Cascade)
  version         Int
  status          String
  schemaVersion   String
  irJson          Json
  sourceHash      String?
  templateHash    String?
  dataSnapshotHash String?
  createdById     Int?
  createdAt       DateTime @default(now())
  supersededAt    DateTime?

  @@unique([bidDocumentId, version])
  @@index([bidDocumentId, status])
  @@map("bid_document_versions")
}

model BidDocumentEvidence {
  id             String   @id
  bidDocumentId  String
  bidDocument    BidDocument @relation(fields: [bidDocumentId], references: [id], onDelete: Cascade)
  sourceId       String
  kind           String
  fileName       String?
  page           Int?
  pageEnd        Int?
  quote          String?
  blockId        String?
  tableId        String?
  bboxJson       Json?
  parserLabel    String?
  evidenceJson   Json?
  createdAt      DateTime @default(now())

  @@index([bidDocumentId, sourceId])
  @@index([bidDocumentId, page])
  @@map("bid_document_evidence")
}

model BidDocumentExport {
  id                String   @id
  bidDocumentId     String
  bidDocument       BidDocument @relation(fields: [bidDocumentId], references: [id], onDelete: Cascade)
  version           Int
  outputId          String
  status            String
  formatsJson       Json
  irSnapshotJson    Json
  templateSnapshotJson Json?
  dataSnapshotJson  Json?
  validationReportId String?
  filePath          String?
  fileHash          String?
  bytes             Int?
  error             String?
  createdById       Int?
  createdAt         DateTime @default(now())
  completedAt       DateTime?

  @@index([bidDocumentId, createdAt(sort: Desc)])
  @@index([status])
  @@map("bid_document_exports")
}

model BidDocumentValidation {
  id             String   @id
  bidDocumentId  String
  bidDocument    BidDocument @relation(fields: [bidDocumentId], references: [id], onDelete: Cascade)
  version        Int
  outputId       String?
  status         String
  reportJson     Json
  createdAt      DateTime @default(now())

  @@index([bidDocumentId, version, createdAt(sort: Desc)])
  @@map("bid_document_validations")
}
~~~

### 11.3 版本和迁移策略

1. Phase 0 只新增 TypeScript IR 和文件 fixture，不改 DB；
2. Phase 1 先增加 \`BidDocument\`、\`BidDocumentVersion\`、\`BidDocumentEvidence\`；
3. Phase 2 再增加导出和验证表；
4. 迁移使用新增表、可回滚、无破坏性改列；
5. 旧 TechnicalPlan 表继续工作；
6. 新表通过 \`projectId\` 关联，不把旧 JSON 一次性迁移；
7. 旧项目没有 BidDocument 时，继续使用既有技术方案导出；
8. 每次迁移前备份并在 staging 用真实 fixture 验证。

## 12. API 设计

使用现有 Fastify route 和任务系统风格。路径建议为 \`/api/bid-documents\`，所有请求通过当前用户和项目权限检查。

| 方法 | 路径 | 用途 | 是否异步 |
|---|---|---|---|
| POST | /bid-documents | 创建 draft | 否 |
| GET | /bid-documents/:id | 读取当前版本摘要 | 否 |
| GET | /bid-documents/:id/versions | 版本列表 | 否 |
| GET | /bid-documents/:id/versions/:version | 读取 IR | 否 |
| POST | /bid-documents/:id/parse-structure | 解析结构候选 | 是，TaskService |
| POST | /bid-documents/:id/match-template | 匹配辅助模板 | 是，可选 |
| POST | /bid-documents/:id/normalize | 规范化和校验 draft | 否/短任务 |
| POST | /bid-documents/:id/confirm | 确认当前版本 | 否 |
| PUT | /bid-documents/:id/ir | 保存用户编辑的 IR | 否，乐观版本 |
| GET | /bid-documents/:id/nodes | 节点树/分页节点 | 否 |
| PUT | /bid-documents/:id/nodes/:nodeId | 更新节点 | 否 |
| PUT | /bid-documents/:id/tables/:tableId | 更新表格结构 | 否 |
| PUT | /bid-documents/:id/fields/:fieldId | 选择字段候选/手工值 | 否 |
| POST | /bid-documents/:id/bind | 执行资料候选匹配 | 是 |
| POST | /bid-documents/:id/validate | IR/绑定校验 | 是 |
| POST | /bid-documents/:id/compile | 编译指定 output | 是 |
| GET | /bid-documents/:id/exports | 导出历史 | 否 |
| GET | /bid-documents/:id/exports/:exportId | 导出状态和报告 | 否 |
| GET | /bid-documents/:id/exports/:exportId/download | 下载文件/zip | 否 |

### 12.1 请求示例

~~~json
POST /api/bid-documents/abcd/confirm
{
  "version": 3,
  "acknowledgeWarnings": ["unresolved-output-split"],
  "confirmationNote": "已核对第 56-61 页固定表单"
}
~~~

返回：

~~~json
{
  "success": true,
  "documentId": "abcd",
  "version": 3,
  "status": "confirmed",
  "validation": {
    "status": "warning",
    "errors": 0,
    "warnings": 1
  }
}
~~~

### 12.2 错误和幂等

- \`400\`：Schema/参数错误；
- \`401/403\`：未登录/项目或模板无权限；
- \`404\`：文档、版本、节点不存在；
- \`409\`：版本冲突、未确认、输出仍在运行；
- \`422\`：证据不足或 IR 结构不可执行；
- \`500\`：编译器/外部转换器失败。

解析、绑定、校验、编译都通过 taskId 幂等：

- 同一 \`documentId + sourceHash + operation\` 已成功时返回已有任务；
- 用户显式 \`force=true\` 才重新运行；
- 编译使用 \`documentId + version + outputId + dataSnapshotHash\` 作为幂等键。

## 13. 前端页面设计

### 13.1 投标文件结构确认页

建议新增：

~~~text
client/src/features/bid-document/
  pages/BidDocumentReviewPage.tsx
  pages/BidDocumentFormPage.tsx
  pages/BidDocumentTablePage.tsx
  pages/BidDocumentExportPage.tsx
  components/BidDocumentTree.tsx
  components/EvidencePanel.tsx
  components/FieldBindingPanel.tsx
  components/TableGridEditor.tsx
  components/StyleProfileEditor.tsx
  api/bidDocument.ts
  types.ts
~~~

布局：

- 左：parts/nodes 树；
- 中：原文引用、页码、截图、表格预览；
- 右：节点类型、顺序、必填、生成模式、数据源、样式、签字盖章；
- 顶部：版本、解析状态、确认、重新解析；
- 底部：错误/警告和未解决项。

### 13.2 表单页

支持：

- 字段列表和原文依据；
- 候选企业/人员/资产；
- 过期和冲突提示；
- 用户手工值；
- 填充前预览；
- 字段级确认。

### 13.3 表格编辑页

支持：

- 原始截图对照；
- 行列新增/删除；
- 合并/拆分；
- 列宽和行高；
- 单元格字段绑定；
- protectedStructure 标识；
- 保存新版本。

### 13.4 模板管理

现有 \`MyTemplatesPage\`、\`ExportFormatPage\` 继续管理样式模板。新增 BidDocument 模板列表时必须区分：

- 结构模板；
- 样式模板；
- 物理 DOCX 文件；
- 项目快照。

不在现有 ExportFormatPage 中塞入整棵投标文件树。

### 13.5 导出页

显示：

- output 文件清单；
- 每个 output 状态；
- 缺失字段；
- 未确认字段；
- 暗标检查；
- 结构/格式/视觉校验；
- 下载和导出历史。

## 14. 异常和边界情况

| 情况 | 处理 |
|---|---|
| 扫描 PDF | MinerU/OCR；保留 page image；结构字段 unknown；人工确认 |
| PDF 解析失败 | 保留失败记录和原文件；允许重试/改本地解析；不生成伪 IR |
| 表格跨页 | 保留 page ranges；Table IR 允许跨页；视觉校验 |
| 合并单元格不明确 | 原图 + 文本证据；进入表格编辑页手工合并 |
| 多签字区域 | 每个 signature/seal 独立 node；字段和位置分开 |
| 未明确商务/技术划分 | outputMode=pending_review；生成待确认项 |
| 多文件要求 | OutputPolicy 多 targets；每个 output 独立编译和校验 |
| 规则冲突 | StyleConflict；显示证据；用户选择后才 confirmed |
| 模板库冲突 | 招标规则优先，保存冲突，不静默覆盖 |
| 企业资料不完整 | candidate 空；required 字段 error；禁止编造 |
| 多个候选 | pending；用户选择 selectedCandidateId |
| 资料过期 | error/warning，保留候选但不可自动确认 |
| AI 结果不完整 | unresolved；局部重解析；不覆盖已确认节点 |
| 用户修改后重新解析 | 新 draft version；保留已确认版本 |
| 用户修改后重生成正文 | 只重生成 contentRef 相关节点，固定节点不变 |
| DOCX 失败 | 导出任务 error，保留 IR/绑定快照，支持重试 |
| PDF 转换失败 | DOCX 仍可提供；PDF output 标记 failed |
| 文档过大 | 分 output 编译、图片压缩、内存/超时限制 |
| 图片过多 | 缓存、尺寸限制、警告和失败占位 |
| Word 分页不一致 | 结构校验通过但视觉 check unknown/failed，要求人工复核 |

## 15. 安全与可靠性

### 15.1 权限和隔离

复用当前 \`requireProject\`、用户 owner、模块权限和模板共享规则：

- BidDocument 必须通过 projectId 校验；
- Evidence/IR/exports 只能从当前项目读取；
- 企业资料按现有共享策略，项目绑定时记录 sourceId；
- 共享模板只读，复制后形成项目版本；
- 下载接口重新校验 projectId 和用户权限。

### 15.2 文件安全

- 复用 multipart 大小限制，并为 PDF/DOCX/图片设置单独上限；
- 按 magic bytes 和扩展名双重校验；
- 所有路径通过现有 \`paths.resolve\`，禁止用户直接提供绝对写路径；
- 临时目录 finally 清理；
- 导出路径仅返回受控 artifact id；
- DOCX 作为 zip 读取时限制 entry 数量和解压大小；
- 不执行上传文档中的宏或脚本；
- 外部图片/Mermaid 访问采用白名单、超时和缓存。

### 15.3 防止模型编造

- 模型输出只能创建 draft；
- 所有关键字段必须有 source/evidence 或 user_input；
- IR Validator 拒绝 model_output 直接满足高风险 required 字段；
- 报价、企业身份、人员、资质、证书和业绩必须用户确认；
- 结构/字段/导出操作写入审计日志；
- 固定表格 protectedStructure 不允许模型重写。

## 16. 测试和验收

### 16.1 单元测试

新增：

- \`bid-document/schema/bid-document-ir.schema.test.ts\`；
- \`irNormalizer.test.ts\`；
- \`treeInvariantValidator.test.ts\`；
- \`tableGrid.test.ts\`：rowSpan/colSpan/空洞/重叠；
- \`fieldBinding.test.ts\`：候选、过期、冲突、确认；
- \`styleResolver.test.ts\`：继承和冲突；
- \`darkMarkValidator.test.ts\`；
- \`outputPlanner.test.ts\`；
- \`nodeCompiler.test.ts\`。

### 16.2 集成测试

至少覆盖：

1. 现有 bid-analysis → draft IR；
2. draft IR → confirmed version；
3. GlobalFact/TechnicalPlan/Asset/Personnel → BindingPlan；
4. fixed form → DOCX table；
5. complex table with merge → DOCX;
6. output planner → multiple files；
7. DOCX structure check；
8. PDF conversion adapter；
9. old TechnicalPlan export regression。

### 16.3 真实文件测试

必须建立 fixture：

- 普通可复制 PDF；
- 扫描 PDF；
- DOCX 固定投标函；
- 6 列 8 行复杂合并表；
- 开标一览表；
- 授权委托书；
- 资格证书附件；
- 技术暗标规则；
- 商务/技术分文件要求。

真实文件验收不能被单元测试替代。

### 16.4 验收标准

Phase 1：

- IR Schema 可校验；
- 结构树可保存多个版本；
- 版本不覆盖旧版本；
- 所有节点可追溯 source refs；
- 旧技术方案流程不变。

Phase 2：

- 固定表单、表格、输出策略至少可抽取为 draft；
- 未知结构生成 unresolved；
- 用户可确认和修正；
- 表格截图/证据可查看。

Phase 3：

- fixed_table 的行列和合并关系经 fixture 验证；
- required fields 可绑定和确认；
- fixed_table 不被正文表格清理删除。

Phase 4：

- 商务、技术和附件至少可输出两个独立 DOCX；
- generated_content 正确引用现有 TechnicalPlan；
- section page setup 按真实 fixture 验证；
- 旧 \`/export/word\` 仍通过回归测试。

Phase 5：

- 企业候选、过期、冲突和确认状态可追溯；
- 关键字段无确认不能编译为 valid。

Phase 6：

- 结构/字段/格式/暗标校验有报告；
- DOCX/PDF 视觉检查明确区分 passed/failed/unknown；
- 历史导出可追溯 IR/template/data/validation snapshot。

## 17. 分阶段实施计划

### Phase 0：技术验证

**目标**

- 验证 \`docx\` 多 section、header/footer、page setup、table merge；
- 验证本地 parser/MinerU 对真实 PDF/DOCX 的页码、表格、合并关系；
- 验证 PDF 转换和页面渲染工具；
- 确认生产是否有 LibreOffice 或其他 PDF 转换器。

**新增验证文件**

- \`server/src/bid-document/experiments/docx-sections.ts\`
- \`server/src/bid-document/experiments/table-merge.ts\`
- \`server/src/bid-document/experiments/parser-fixtures.ts\`
- \`server/test-fixtures/bid-document/\`

**不改数据库/API。**

**风险**

- parser 不能提供坐标/合并；
- docx 库不能稳定表达连续分节；
- 生产没有 PDF 转换工具。

**验收**

- 生成 A4/A3、横竖向、两个 section、不同 header/footer 的 fixture；
- 复杂表格 merge 在 Word/PDF 中可检查；
- 记录不支持的属性，形成最终技术边界。

### Phase 1：BidDocumentIR

**目标**

- 新增 types、JSON Schema、Normalizer、Validator；
- 以文件或临时存储验证 draft/confirmed 生命周期；
- 不改变现有工作流。

**新增文件**

- \`server/src/bid-document/types.ts\`
- \`server/src/bid-document/schema/bid-document-ir.schema.json\`
- \`server/src/bid-document/normalize.ts\`
- \`server/src/bid-document/validate.ts\`
- \`server/src/bid-document/ids.ts\`
- \`server/src/bid-document/types.test.ts\`

**数据库**

- 推荐新增 \`BidDocument\`、\`BidDocumentVersion\`、\`BidDocumentEvidence\`；
- 不迁移旧 TechnicalPlan JSON。

**API/前端**

- 先提供只读/保存 draft API；
- Review UI 最小结构树。

**验收**

- Schema 和不变量测试通过；
- 版本可以创建、复制、确认、作废；
- 没有任何旧技术方案回归。

### Phase 2：结构解析和确认

**目标**

- 扩展 fixedBidDocumentFormat、responseFormatRules；
- 候选合并；
- 来源 evidence；
- 固定表单/表格 draft；
- 结构确认页面。

**修改/新增**

- 修改 \`server/src/tasks/utils/bidAnalysis.ts\`：增加独立 Prompt 任务；
- 新增 \`server/src/bid-document/extractor.ts\`；
- 新增 \`server/src/bid-document/evidenceAdapter.ts\`；
- 新增结构任务 runner；
- 新增 \`client/src/features/bid-document\` 页面和 API。

**数据库**

- Evidence 和 Version 表使用 Phase 1 模型。

**验收**

- 真实招标文件能产生候选结构；
- 每项有 evidence 或明确 unknown；
- 用户可修改、保存和确认；
- 旧 bid-analysis 输出兼容。

### Phase 3：表单、表格和绑定

**目标**

- Table IR、Form IR；
- 合并/拆分编辑；
- 字段候选和资料绑定；
- protected structure。

**复用**

- \`KnowledgeItem\`、\`AssetItem\`、\`PersonnelProfile\`；
- \`TechnicalPlanGlobalFactGroup\`；
- \`Project\`。

**新增**

- DataSource Adapter；
- Binding Resolver；
- 表格编辑器；
- fields/tables API；
- 校验器。

**验收**

- 固定表格行列、合并和字段绑定可保存；
- 缺失/冲突/过期数据被阻止或提示；
- 正文表格处理不影响 fixed_table。

### Phase 4：文档编译和多输出

**目标**

- DocumentCompiler；
- OutputPlanner；
- Form/Table/Attachment Renderer；
- 复用 docxBuilder；
- 多 DOCX 输出；
- section 配置。

**修改**

- \`server/src/export/service.ts\` 增加新编译入口，保留旧 \`exportWordToBuffer\`；
- \`server/src/export/docxBuilder.ts\` 抽取可复用 primitives；
- 新增 \`server/src/export/bidDocumentCompiler.ts\`；
- 新增 OOXML adapter（仅在 Phase 0 证明需要时）。

**验收**

- 商务和技术至少两个独立 output；
- generated_content 读取现有正文；
- fixed_form/fixed_table 正确渲染；
- 旧技术方案导出不变。

### Phase 5：企业资料自动填充

**目标**

- 企业/人员/资质/附件候选；
- 用户确认；
- 附件插入和有效期检查。

**新增**

- \`DataSourceAdapter\` 实现；
- Binding UI；
- 资料快照；
- 附件编译。

**验收**

- 关键字段没有确认不能 valid；
- 候选、冲突、过期和来源可见；
- 不生成虚构企业字段。

### Phase 6：校验和质量控制

**目标**

- IR/字段/表格/样式/暗标/DOCX/PDF 校验；
- 导出快照；
- 视觉检查报告。

**新增**

- \`server/src/bid-document/validation/\`；
- \`BidDocumentExport\`、\`BidDocumentValidation\`；
- 导出页和历史页。

**验收**

- 每个 output 有结构和字段报告；
- 可区分自动通过、失败、未知；
- 历史导出可追溯所有快照。

## 18. 风险分析

| 风险 | 影响 | 缓解 |
|---|---|---|
| PDF/扫描件没有结构信息 | 无法保真固定表格 | 原图证据 + 人工表格编辑；不伪造 |
| DOCX 库 section 能力不足 | 商务/技术排版不完整 | Phase 0 验证；最小 OOXML adapter |
| 用户确认成本高 | 流程变慢 | 先展示高价值结构，按风险优先确认 |
| IR 过度复杂 | 开发和维护成本高 | 第一阶段 JSON snapshot；节点和字段先统一 |
| 旧流程回归 | 影响现有用户 | 保留旧导出入口，新增编译入口并行 |
| 企业资料模型不完整 | 自动填表覆盖率低 | DataSource Adapter + 候选/人工确认 |
| 多文件规则不明确 | 输出错误 | outputMode=pending_review，禁止自行决定 |
| 视觉差异 | Word/PDF 与预览不一致 | PDF fixture 和视觉校验，不把浏览器预览当最终证据 |
| 资料泄露 | 严重合规风险 | projectId/owner 校验、路径隔离、下载授权、审计 |
| 模型格式不稳定 | IR 无法落库 | Ajv、修复/重试、draft-only、人工确认 |

## 19. 待人工确认的问题

开始正式开发前必须确认：

1. 生产是否安装 LibreOffice，是否允许用它转 PDF；
2. 是否接受新增 \`bid_documents\` 相关表；
3. 商务/技术/报价文件实际需要哪些输出格式；
4. 是否必须保留原始表格截图作为附件；
5. 企业资料的权威来源是 \`AssetItem\`、KnowledgeBase 还是新增结构化企业字段；
6. 暗标规则中哪些身份信息必须自动检测；
7. 是否需要用户上传完整 DOCX 物理模板；
8. 用户是否接受对复杂表格进行人工重建；
9. 真实招标文件中的页码和表格坐标需求；
10. 导出 PDF 和视觉检查的部署工具；
11. 历史导出是否需要长期文件保留；
12. 是否允许项目输出 zip，是否需要加密。

## 20. 核心问题回答

### 1. 当前最应该新增的核心模块是什么？

**BidDocumentIR + Document Compiler。**

IR 解决结构、来源、确认和版本；Compiler 解决多文件、节点、表格、表单、分节和样式。两者之间的接口是最重要的 seam。

### 2. 是否应该新增 BidDocumentIR？

**应该。**

它能把 \`fixedBidDocumentFormat\` 从模型文本结果提升为可校验、可确认、可追溯、可编译的结构。

### 3. 如何将 fixedBidDocumentFormat 转换为可执行模板？

~~~text
fixedBidDocumentFormat
→ Candidate Extractor
→ Evidence Linker
→ IR Normalizer
→ Table/Form normalizer
→ Ajv + graph invariant validation
→ User confirmation
→ BidDocumentVersion
~~~

模型只产生候选；程序生成 ID、补默认值、校验引用和状态；用户确认后才可编译。

### 4. 如何保留 PDF 中的固定表格结构？

优先使用解析器提供的 cell grid/merge/坐标；当前代码不能确认这些能力稳定存在，所以必须：

- 保留原始页/表格截图；
- 结构识别失败时标记 unknown；
- Review UI 支持手工行列和合并；
- confirmed Table IR 才进入 DOCX compiler。

不能把 Markdown 表格当作原始结构的充分替代。

### 5. 如何将 TechnicalPlan 接入完整投标文件？

IR 的 \`generated_content\` 节点保存 \`contentRef\` 指向：

~~~text
TechnicalPlanOutlineNode
→ TechnicalPlanContentSection
→ confirmed content version
~~~

编译器读取引用，不复制或接管 TechnicalPlan 的生成职责。

### 6. 如何决定输出一个还是多个 Word？

由 \`OutputPolicy\` 表示：

- 招标明确分开：多个 output；
- 招标明确合并：single_document；
- 无法确认：pending_review；
- 用户确认后冻结 version；
- OutputPlanner 按 outputId 生成独立 DOCX/PDF/ZIP。

### 7. 如何实现商务标与技术暗标不同排版？

每个 part/output/section 绑定 StyleProfile，编译器生成不同 Word sections 或不同文件。暗标规则通过 \`darkMarkRules\` 动态配置，不能写死。

### 8. 如何让企业资料自动填入固定表单？

字段识别后调用 DataSourceAdapter，返回候选、来源、有效期和冲突；用户选择并确认 \`selectedCandidateId\` 后，Form/Table Renderer 才填值。

### 9. 如何防止模型编造企业资料和投标数据？

- model_output 不可直接满足高风险字段；
- 关键字段必须 source 或 user_input；
- required 字段无确认时编译失败；
- 报价、企业身份、人员、证书和业绩只接受已确认候选；
- 全部绑定结果写入快照和审计。

### 10. 如何实现模板人工确认和版本管理？

draft → pending_review → confirmed 状态机；每次解析或编辑新建 \`BidDocumentVersion\`，旧版本不可变；导出记录保存版本号和快照 hash。

### 11. 如何保证固定表格不被现有处理流程破坏？

IR 表格节点与 Markdown 内容表格分离。现有 \`removeTablesBeforeIllustration()\` 只接收普通内容上下文；fixed_table/response_table 由 Compiler 独立处理，且 protectedStructure 校验。

### 12. 如何不影响现有功能？

- 保留所有旧 runner；
- 保留旧 TechnicalPlan 表；
- 保留 \`POST /export/word\` 和 \`buildDocxResult\`；
- 新增 BidDocument API/任务/编译入口；
- 旧项目没有 IR 时继续走旧导出；
- 用回归 fixture 验证原目录、正文、模板和导出。

### 13. 第一阶段最小可交付版本是什么？

Phase 1 最小版本应包含：

1. BidDocumentIR TypeScript 类型；
2. JSON Schema + Ajv 校验；
3. draft/confirmed 版本存储；
4. 从现有 \`fixedBidDocumentFormat\` 生成基础 parts/nodes；
5. evidence/unresolved 状态；
6. 结构树只读/编辑页面；
7. 不生成完整 DOCX，不修改旧工作流。

### 14. 当前最大技术风险是什么？

**原始 PDF/DOCX 的表格和版式证据不足。**

如果解析器只给 Markdown，系统无法证明合并单元格、坐标、签章位置和分节规则。这个风险必须在 Phase 0 用真实文件验证，不能靠 Prompt 解决。

### 15. 哪些问题必须先技术验证？

1. \`docx\` npm 包多 section/header/footer/page number 能力；
2. PDF/DOCX 解析器的 page/bbox/rowSpan/colSpan；
3. 生产 PDF 转换和渲染工具；
4. 复杂表格在 Word/PDF 中的分页；
5. 图片/签章和暗标 OCR；
6. 多文件 zip 和长期 artifact 存储；
7. 真实招标文件中 output policy 的可识别程度。

## 21. 关键代码文件索引

### 现有模块

- \`server/src/index.ts\`
- \`server/src/tasks/service.ts\`
- \`server/src/tasks/runners/bid-analysis.ts\`
- \`server/src/tasks/runners/outline-generation.ts\`
- \`server/src/tasks/runners/global-facts-generation.ts\`
- \`server/src/tasks/runners/content-generation.ts\`
- \`server/src/tasks/utils/bidAnalysis.ts\`
- \`server/src/tasks/utils/outlineGenerationHelpers.ts\`
- \`server/src/tasks/utils/globalFactsHelpers.ts\`
- \`server/src/tasks/utils/contentGenerationHelpers.ts\`
- \`server/src/technical-plan/store.ts\`
- \`server/src/document/parser.ts\`
- \`server/src/document/doc2markdown/convert.mjs\`
- \`server/src/document/mineru.ts\`
- \`server/src/knowledge-base/store.ts\`
- \`server/src/templates/store.ts\`
- \`server/src/templates/docxStyleImport.ts\`
- \`server/src/export/service.ts\`
- \`server/src/export/docxBuilder.ts\`
- \`server/src/routes/export.ts\`
- \`server/prisma/schema.prisma\`
- \`client/src/features/technical-plan/pages/TechnicalPlanHome.tsx\`
- \`client/src/features/export-format/pages/ExportFormatPage.tsx\`

### 建议新增模块

- \`server/src/bid-document/types.ts\`
- \`server/src/bid-document/schema/bid-document-ir.schema.json\`
- \`server/src/bid-document/normalize.ts\`
- \`server/src/bid-document/validate.ts\`
- \`server/src/bid-document/evidenceAdapter.ts\`
- \`server/src/bid-document/extractor.ts\`
- \`server/src/bid-document/repository.ts\`
- \`server/src/bid-document/binding.ts\`
- \`server/src/bid-document/outputPlanner.ts\`
- \`server/src/export/bidDocumentCompiler.ts\`
- \`server/src/export/renderers/formRenderer.ts\`
- \`server/src/export/renderers/tableRenderer.ts\`
- \`server/src/export/renderers/attachmentRenderer.ts\`
- \`server/src/export/ooxml/sectionAdapter.ts\`
- \`server/src/bid-document/validation/\`
- \`client/src/features/bid-document/\`

## 22. 推荐方案总结

推荐采用：

~~~text
现有解析/任务/事实/正文/知识库
          ↓
Evidence Adapter
          ↓
BidDocumentIR（版本化、可校验、可确认）
          ↓
Data Binding Resolver
          ↓
Output Planner
          ↓
Document Compiler
          ↓
现有 docxBuilder 基础渲染 + 最小 OOXML section adapter
          ↓
DOCX/PDF + 多层 Validation Report
~~~

其中：

- **保留**：现有招标解析、目录、事实、正文、知识库、AI Service、Agent、DOCX 基础渲染；
- **新增**：IR、证据、表单/表格结构、字段映射、输出规划、编译器、校验器和审查页面；
- **调整**：fixedBidDocumentFormat 的结果归一化、导出输入 seam、模板版本、项目级导出快照；
- **暂不引入**：微服务、消息队列、向量数据库、全新 DOCX 库。

本设计的最小安全路径是先完成 Phase 0 和 Phase 1。只有在确认真实 PDF/DOCX 证据和 \`docx\` section 能力后，才开始 Phase 2 的固定表单和 Phase 4 的多文件编译。

