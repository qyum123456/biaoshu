# 动态文档识别与 MinerU 协作方案

## 1. 设计修正

不能把检索语料固定成“公告、须知、技术要求、合同、评分标准”五类，也不能依赖“投标文件格式”这个固定标题。不同文件可能使用“投标文件编制说明”“响应文件组成及格式”“技术标格式”“附件格式”“投标文件编写要求”等名称，也可能没有格式总标题。

系统要根据 MinerU 解析结果、原始 DOCX 结构和上下文语义动态判断：

- 哪些内容是检索语料；
- 哪个区域是最终投标文件格式；
- 哪些位置是固定字段和固定表格；
- 哪些位置是 AI 正文；
- 哪些位置只能人工签字、盖章或补充。

## 2. MinerU 共享解析层

当前上传链路已经支持 MinerU，并返回 `full.md`、图片、解析标签和内容哈希，同时保留 DOCX 原始二进制。MinerU 结果不能只作为一段长 Markdown，而应转换成共享解析块：

```ts
interface ParsedBlock {
  blockId: string;
  sourceId: string;
  sourceVersion: string;
  page?: number;
  blockIndex: number;
  parentBlockId?: string;
  headingPath: string[];
  text: string;
  markdown: string;
  blockType: 'heading' | 'paragraph' | 'table' | 'list' | 'image' | 'page-break' | 'unknown';
  table?: { headers: string[]; rows: string[][] };
  imageRefs?: string[];
  styleHints?: Record<string, unknown>;
}
```

同一批解析块供招标分析、格式识别、RAG 检索、全局事实、目录、正文、固定字段填充和导出待办使用。MinerU 负责“看懂文档”，原始 DOCX OOXML 负责“按原版式写回”。所有任务引用同一个 `parseRunId`、`sourceVersion` 和 `sourceFileHash`。

## 3. 动态文档角色

使用语义角色代替固定栏目名：

```ts
type SourceRole =
  | 'project_identity'
  | 'eligibility'
  | 'submission_rule'
  | 'technical_requirement'
  | 'business_requirement'
  | 'commercial_requirement'
  | 'evaluation_rule'
  | 'delivery_acceptance'
  | 'contractual_term'
  | 'response_format_instruction'
  | 'fixed_output_template'
  | 'attachment_instruction'
  | 'unknown';
```

角色由标题路径、条款编号、邻近词、表格列名、约束词、文档位置、固定表格结构、MinerU 版面结果和 AI 分类共同决定。每个块保存角色、置信度、证据块和分类原因。低置信度内容可以参与普通检索，但不能成为高风险字段的唯一依据。

## 4. 动态格式入口

格式入口识别分三级：

1. **显式标题**：识别“投标文件格式”“投标文件编制说明”“响应文件组成及格式”“技术标格式”“附件格式”等同义表达，先剥离编号和空格，再做语义匹配。
2. **说明语义**：识别“文件由……组成”“应按以下顺序编制”“格式见附件”“各部分内容如下”“应使用统一格式”“签字盖章装订要求”等连续区域。
3. **模板结构**：识别封面、投标函、固定表格、空白单元格、`×××`、下划线、签字盖章、项目名称、项目编号和报价字段等组合特征。

系统保存多个 `scopeCandidates`，每个候选包含起止块、证据和置信度，再生成 `scopeDecision`。无法可靠定位时应进入人工待办或阻止导出，不能把整份招标文件当成投标文件。

## 5. 动态检索意图

字段、表格和正文节点各自生成检索意图，不按固定栏目盲目召回：

```ts
interface RetrievalIntent {
  targetId: string;
  targetType: 'field' | 'section' | 'table' | 'output-scope';
  query: string;
  includeRoles: SourceRole[];
  excludeRoles: SourceRole[];
  requiredEvidence: number;
}
```

示例：项目名称优先检索 `project_identity`；交付日期优先检索交付、工期和节点语义；技术响应表优先检索技术要求、评价规则和参数表；合同响应优先检索合同、交付验收和提交要求；资格表优先检索资格条件和附件说明。格式区域主要回答“填什么、填在哪里、填成什么样”，不能作为企业事实的唯一来源。

## 6. MinerU 任务协作

```text
MinerU parse task
  ├── ParsedBlock store
  ├── source role classification
  ├── output scope detection
  ├── format field detection
  ├── tender analysis
  ├── outline generation
  ├── global facts
  └── retrieval index
```

- 解析任务只产生块、表格、图片和来源定位；
- 格式识别任务产生输出范围、字段和表格绑定；
- 招标分析任务提取要求、评分、资格、交付和风险事实；
- 填写计划统一关联正文节点和固定字段；
- 正文任务生成技术方案等可扩写内容；
- 字段填充任务根据召回证据填写固定格式；
- 编排任务最终写回原始 Word。

建议增加：

- `server/src/document/parsedBlocks.ts`；
- `server/src/document/sourceRoles.ts`；
- `server/src/bid-document/scopeDetection.ts`；
- `server/src/bid-document/fieldBindings.ts`；
- `server/src/retrieval/intent.ts`；
- `server/src/retrieval/evidence.ts`；
- `server/src/bid-document/fillPlan.ts`。

## 7. 验收场景

必须覆盖：

1. 标题为“投标文件格式”；
2. 标题为“投标文件编制说明”；
3. 标题为“响应文件组成及格式”；
4. 只有附件，没有格式总标题；
5. 格式主要位于表格中；
6. 公告、技术要求和格式分属多个上传文件；
7. MinerU OCR 导致标题有空格或错字；
8. 同一文件存在多个格式候选区；
9. 格式说明与实际封面之间有目录或说明页；
10. 无法可靠识别格式入口。

验收结果要记录：输出范围、识别依据、置信度、可填写字段数、召回证据数、自动填写数、待人工数，以及公告/须知是否错误进入最终 Word。
