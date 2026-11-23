# Phase 2A：Bid Structure Extraction 实施报告

## 验收结论

**Phase 2A 代码切片已完成，合成数据验收通过。真实招标文件与真实模型端到端验证未完成，因此不能据此宣称真实项目上的识别准确率已通过。**

这次没有修改 `bid-analysis` 的输入、输出、Prompt、Task Runner 或 API；新结构提取作为独立 Task 调用现有 AI Service，在生成合法 IR 后通过 Phase 1B Repository 创建 Draft。新 Draft 始终以 `draft` 状态保存，不会自动确认。

## 现有架构复用情况

| 能力 | 现有实现与本阶段复用方式 |
|---|---|
| 招标文件解析 | `server/src/document/parser.ts` 的 `parseDocument()` 返回 Markdown、parserLabel、Markdown hash 等；上传后的源 Markdown 由 `technical-plan/store.ts` 按 source ID 保存，本阶段逐源读取，不改解析器。 |
| PDF 证据 | `server/src/document/doc2markdown/convert.mjs` 的 PDF 内部解析按页读取，但现有 Markdown 通常拼接页面；因此 IR 只写可核验的源文件 ID、原文 quote、Markdown 行号，不猜页码或 bbox。 |
| MinerU | `server/src/document/mineru.ts` 消费 `full.md` 和图像；当前返回形态没有供本模块稳定使用的页码/bbox/原始表格网格。没有调用真实 MinerU API。 |
| bid-analysis | `server/src/tasks/runners/bid-analysis.ts` 已将任务结果保存在 `bidAnalysisTasks[id].content`。Adapter 复用 `fixedBidDocumentFormat` 和 `responseFileRequirements`，作为提示上下文；原文仍是判断结构和引用的依据。 |
| 模型调用与任务 | 新任务复用 `TaskService`、`TaskRunnerContext.aiService.collectJsonResponse`、项目模型配置、项目任务锁和任务状态持久化。没有新增 Provider、AI Proxy 或依赖。 |
| IR 验证与存储 | 复用 `normalizeAndValidateBidDocumentIR()`、`BidDocumentRepository` 和 `PrismaBidDocumentStorage`。提取器不直接写数据库。 |
| 人工审核 | 复用既有 `BidDocumentReviewPage` 和 `/api/bid-documents` 列表/读取/确认接口。任务成功后审核页刷新并打开新 Draft。 |

### 关键现状依据

- `server/src/document/parser.ts`：`ParseDocumentResult` 暴露解析 Markdown、解析器标签和 Markdown hash，不暴露原始上传文件 ID、页码或 bbox。
- `server/src/technical-plan/store.ts`：保存 `tenderFiles` 的 source ID、文件名、Markdown 路径、content hash 和 parser label；`readTenderSourceMarkdown(projectId, sourceId)` 按项目和 source ID 读取解析文本。
- `server/src/tasks/utils/bidAnalysis.ts`：内置 `responseFileRequirements` 和 `fixedBidDocumentFormat` 提取项；后者包括 document_parts、attachments、global_requirements 和 unresolved_items 等字段。
- `server/src/prompts/store.ts`：bid-analysis Prompt 可从数据库读取并被管理配置覆盖，所以 Adapter 将它视作提示线索并对结构进行独立校验。
- `server/src/tasks/service.ts`：已提供 Task Runner 注册、项目级锁、进度上报和 AI 配置注入。
- `server/src/routes/bid-documents.ts` 与 `server/src/bid-document/repository.ts`：项目隔离、版本 CAS、Draft 保存和人工确认。

## 新增提取模块

代码位于 `server/src/bid-document/extraction/`：

- `types.ts`：结构提取结果类型，区分 explicit / inferred / unknown，以及 required / optional / conditional / unknown。
- `schema/bid-structure-result.schema.json`：Ajv 2020-12 校验的模型结果 Schema；拒绝未知节点类型、缺字段、越界结构和未经定义的额外字段。
- `prompts.ts`：两阶段 Prompt。第一阶段提取文件组成和递交策略；只有第一阶段发现可证实的部分，第二阶段才细化表单、表格提示、附件和节点。
- `bidAnalysisAdapter.ts`：解析既有 fixedBidDocumentFormat JSON，并整理既有响应文件要求，作为提取上下文；不把旧结果的 source 字段当成已经核实的原文引用。
- `resultValidator.ts`：模型响应进入归并/映射前执行结构 Schema 校验。
- `normalizer.ts`：跨片段去重、按提取顺序归并、合并重复节点和字段，并将矛盾作为 conflict/unresolved 保留。
- `mapper.ts`：将结构结果映射到现有 BidDocumentIR，生成稳定的 part/node/field ID、父子关系、表单、附件 asset 和来源证据。
- `service.ts`：分段调用模型、校验、归并、IR 映射、IR 验证，然后调用 Phase 1B Repository 保存 Draft。

## 提取结果 Schema 与证据规则

结构结果包括：

- `outputMode`、`outputs`：单文件/多文件/招标定义/未知；每个输出含递交格式、必选性、拆分方式、对应部分和原文证据。
- `parts`：商务、技术、报价、资格、附件或自定义部分；每部分含原文顺序、必选性、说明、证据和节点。
- `nodes`：cover、toc、fixed_form、fixed_table、attachment、generated_content、response_table、composite、unknown；字段和表格提示各自保留引用。
- `conflicts`、`unresolvedItems`：来源冲突、未知拆分、无法归类、引文缺失等。

模型响应没有置信度数值字段，也没有页码/bbox 字段。Mapper 只在 quote 能匹配到对应 source 文件 Markdown 时生成 SourceRef；引用丢失或 sourceId 越界会成为错误项，越界 sourceId 会直接使提取失败。IR 的 `SourceRef` 增加了可选 `contentHash`，兼容旧版本；页码只在解析器真实提供时才可填写，而当前工作流没有向此模块提供可信页码。

来源准确度限于“当前项目导入的 Markdown 源文件”。系统没有保留本次读取可用的原始 PDF/DOCX 文件 ID，因此报告不会把 source ID 称为原始上传文件 ID。

## IR 映射与安全策略

- 仅输出模型从招标原文找到的部分，不会补造常见投标函、授权书或资格附件。
- 输出拆分没有明确证据时，`outputMode` 留在 `pending_review` 并加入阻塞项。
- 关键必选性未知、推断性结构、引文未核实、来源冲突均会进入 unresolved；Confirm 会由现有 Validator 拒绝，直到人工处理。
- fixed_form 字段映射到 `BidDocumentField` 和 `BidDocumentForm`；签字/盖章字段形成签字/盖章节点。
- attachment 映射成 attachment node 和待匹配 asset，不填入企业资料。
- fixed_table 仅记录标题、原文列名和填写提示到节点 metadata，不伪造行列、合并单元格或物理表格。提示 `tableStructureStatus=description_only_not_reconstructed` 并留审核告警。
- `generated_content` 只用于招标文件明确要求编写的内容；没有绑定现有 TechnicalPlan 章节或生成正文。
- 草稿创建前运行 IR Schema 和 Invariant Validator。任何 IR 校验失败都不会调用 Repository 创建记录。
- 项目已有 Draft/Confirmed 时，任务默认拒绝；只有审核页用户显式选择创建独立草稿才继续，旧版本不会被覆盖。

## Task、API 与前端流程

新任务类型为 `extract-bid-document-structure`：

```text
POST /api/tasks/start-bid-document-structure-extraction
  → TaskService 项目锁与模型配置
  → Bid Structure Extraction Runner
  → 读取 tenderFiles source Markdown 和 bid-analysis 状态
  → 两阶段分块模型提取
  → Result Schema 校验与归并
  → BidDocumentIR Mapper + Normalizer/Validator
  → BidDocumentRepository.createDraft()
  → Task 状态成功并返回 documentId/version
  → 结构审核页刷新并打开 Draft
```

前端通过既有“投标文件结构审核”菜单操作。点击“从当前招标文件提取”后显示任务进度；项目已有文档时弹出创建独立草稿确认。结构提取结束后，新版本在左侧项目文档列表中打开，可使用现有 JSON 编辑器修改、保存并人工确认。

本阶段新增的任务持久化字段由 `TechnicalPlanTask` 现有字符串 type 承载，未新增数据库模型，也未执行迁移。

## 自动化测试与执行结果

合成测试夹具：`server/src/bid-document/extraction/fixtures/tender-structure-synthetic.md`，包含商务/技术/报价分别递交、DOCX/PDF、投标函签章、两项资格附件、技术方案章节和分项报价表。仓库中没有发现可用于本阶段的 PDF/DOCX 招标样本。

新增测试覆盖：

- bid-analysis 结构结果 Adapter；
- 结果 Schema 接受/拒绝；
- 重复章节去重和冲突保留；
- 多文件拆分及商务/技术/报价映射；
- 多附件和固定表单签章字段；
- 固定表格仅生成描述提示、不生成物理网格；
- exact quote/source ID/Markdown 行号追溯，不猜页码；
- 引文不匹配、错误 sourceId、未知输出策略；
- 不虚构常见投标函，保留非标准标题；
- 分层提取在无组成时跳过节点细化；
- Schema 失败不创建 Draft；
- 已有文档默认不覆盖，显式创建独立 Draft；
- 人工 Confirm 产生新版本。

验证结果：

- 服务端定向测试：**41 项通过**，含 IR、Repository、结构提取、BidDocument 路由、TaskService 与响应偏离兼容测试。
- 菜单测试：**2 项通过**。
- 服务端 TypeScript 构建：通过。
- 前端 `tsc --noEmit`：通过。
- 前端 Vite 生产构建：通过；仍显示项目原有的大型 bundle 提示。
- `prisma validate`：通过。
- `git diff --check`：通过。
- 未安装依赖、未运行迁移、未修改 Word 导出链。

本阶段未调用真实模型 API；模型结构响应以严格 fake AI 测试。也未调用 MinerU 在线 API、未运行真实上传 PDF/DOCX 的端到端任务。

## 未解决问题与风险

1. 当前 PDF Markdown 通常丢失逐页边界；MinerU 输出适配也没有向本模块提供稳定页码/bbox。因此 quote 只能追溯到源文件 Markdown 和行号，不能定位 PDF 页码或页面坐标。
2. 真实招标文件和真实配置模型未用于端到端验证。Prompt 的实际召回率、不同代理对 JSON 输出的稳定性、长文件成本都尚未测量。
3. 现有 fixedBidDocumentFormat 与 responseFileRequirements 内容是自由文本/JSON 字符串，且可能被管理员自定义；Adapter 尽力提取结构线索，但无法为旧结果补造引用。引用必须由本次模型从原文重新给出并验证。
4. 复杂固定表格本阶段只提取描述性提示；没有物理结构重建，也没有表格预览/可视化编辑。
5. 前端审核目前仍是 JSON 编辑；不提供结构树拖拽或表格合并编辑。
6. 项目未执行 Phase 1B 数据库迁移。本次 Task Runner 的 Prisma 读写已编译，数据库真实事务仍需在开发数据库迁移后做集成验证。

## 最终问题回答

| 问题 | 结论 |
|---|---|
| 是否能够读取真实招标文件？ | **代码路径支持**：读取既有上传/解析后的源 Markdown；本次没有真实招标文件样本，因此真实读取未验证。 |
| 是否能识别商务标、技术标和报价文件？ | **合成 fixture 验证通过**；真实招标文件准确率未验证，原文未明确时会标 unknown/pending_review。 |
| 是否能识别固定表单和附件？ | **合成 fixture 验证通过**，可映射 fixed_form、字段、签字/盖章节点及附件 asset；不会填企业事实。 |
| 是否能关联原始来源证据？ | **部分具备**：关联导入 source ID、文件名、hash、parser label、可核实 quote 和 Markdown 行号；没有可信页码/bbox或原始文件 ID。 |
| 是否能生成合法 BidDocumentIR Draft？ | **合成结果已通过 Ajv2020 和 IR Invariant Validator，并经 Repository 保存测试**；模型/真实文件端到端未验证。 |
| 是否能通过 Phase 1B 审核页面修改和确认？ | **代码已连接既有列表、编辑、保存、版本和 Confirm 流程**；未在有数据库迁移的运行环境中做浏览器端到端操作。 |
| 是否保持旧 bid-analysis 兼容？ | **实现层保持**：旧 Task Runner、Prompt、API 均未改；共享 TaskService 回归测试通过。仓库没有独立 bid-analysis runner 回归测试可执行。 |
| 是否可以进入 Phase 2B？ | **模块接口已具备，但建议先用真实招标文件跑一轮端到端验收**，验证模型召回、证据定位和用户修改体验后再进入编译器/表格处理。 |


## 真实项目 1010 验证补充（后续实测，覆盖前文“未进行真实验证”的状态）

用户提供项目 `1010` 后，读取了项目 `projectId=11` 的已保存 MinerU Markdown：单个源文件、约 40,123 字符。没有重传 PDF，也没有把文件内容写入报告。

通过项目当前配置的模型实际运行了组成识别和节点细化。过程中严格 Schema 两次拒绝了模型的非规范响应（未知节点种类/短引文；之后省略必需字段/错误 unresolved 类型）。增加安全归一化后，第三次运行成功；未绕过 Schema 或 IR Validator。模型输出摘要为：

- `outputMode=tender_defined`；识别一个“投标响应文件分册”，其 split 标记为 combined，但格式为 unknown。
- 识别 12 个文件组成部分，涉及投标文件封面、投标（响应）函、声明函、报价表、技术/商务/其他要求应答表、资格证明、其他证明和承诺函等。
- 映射 28 个 IR 节点、3 个表单、8 个附件 asset 提示。模型没有返回可核实的固定表格列提示，因此不计为已识别并还原了表格网格。
- IR Validator 通过；共 7 个 unresolved，其中包括一条未能在源 Markdown 中核实的 quote（error），以及文件格式/命名、附件范围和模板正文缺失等 warning。IR 状态保持待审核，不能据此自动确认。

**持久化未完成：**查询项目 Draft 时，当前数据库返回 Prisma `P2021`，提示 `public.bid_documents` 表不存在。真实提取结果只在进程内完成映射/校验，设置 `persisted=false`，没有写数据库，所以审核页不能打开该结果。我没有运行迁移。仓库已有 Phase 1B migration，但需要先在目标开发数据库应用，再重跑任务并从 UI 检查版本历史和人工确认。

前面“本阶段未调用真实模型/未运行真实上传文件”的表述已被本节实测更新；合成数据测试结果仍有效。真实模型与单个真实 MinerU 解析文本的提取链已执行，真实数据库持久化和浏览器审核闭环仍未验证。

### 对原验收问题的更新

- 真实招标文件读取：已验证读取项目 1010 保存的源 Markdown。
- 商务/技术/报价及表单/附件：真实模型已给出结构候选并映射到 IR；识别准确性仍需人工逐项校正，不能当作已确认结论。
- 来源追溯：大多数引用可核对并生成源 ID/hash/Markdown 行号；有一条引用失败并进入阻塞项；没有 PDF 页码或 bbox。
- 合法 BidDocumentIR：真实模型结果已通过 Ajv2020 与 IR 不变量校验，但 unresolved error 阻止自动 Confirm。
- Phase 1B 页面编辑/确认：仍未验证，因为数据库缺少 `bid_documents` 表，结果尚未持久化。
- Phase 2B：建议先应用既有 Phase 1B 迁移并完成真实 Draft 持久化与浏览器审核，再开始编译器阶段。

## Phase 1B 持久化与审核页闭环补充（授权迁移后）

用户授权后，先确认当前 Prisma 配置连接 PostgreSQL 的 `pg_db`，迁移状态显示唯一未应用项为 `20261110120000_bid_document_ir`。该 migration 只创建 `bid_documents` 与 `bid_document_versions` 两张表、索引和外键；随后运行 `npx prisma migrate deploy --schema prisma/schema.prisma`，迁移成功。迁移后 `prisma migrate status` 显示 schema up to date。

在项目 1010 上重新运行真实两阶段提取，并通过 `BidDocumentRepository` / `PrismaBidDocumentStorage` 保存和读回。数据库读回结果为：

- `documentId=bd-4af50595-ae63-4241-8233-63c193b8fbdc`
- 当前版本：`1`，状态：`draft`；快照 schemaVersion `1.0.0`
- snapshot IR 状态：`draft`；输出策略 `pending_review`
- 12 个部分、30 个节点、5 个表单、3 个附件 asset 提示、1 个表格描述提示；物理 `tables` 仍为空（未重建表格网格）
- 存在需人工处理的 unresolved 项，其中包括无法核实的原文引用和未知递交格式/拆分信息；没有执行 Confirm。

数据库确认该项目有一条 `BidDocument` 和一个不可变版本快照。**浏览器审核页面的视觉/交互验证未完成**：Computer Use 浏览器宿主不可用（浏览器访问 host unavailable，Windows app 列表超时）；这不影响 Prisma 仓储读回，但无法在界面上截图确认新 Draft 显示。重开项目 1010 的“投标文件结构审核”页面后，应能从项目列表看到此 draft id 和 v1。

前文“数据库缺少表、尚未持久化”的段落描述的是迁移前状态；本节记录迁移后的最终状态并覆盖该限制。未经用户人工审核，提取结果仍为 draft，未确认。

## 最终迁移后验收状态

- 已应用唯一待执行的 Phase 1B migration `20261110120000_bid_document_ir`；`prisma migrate status` 返回 Database schema is up to date，`prisma validate` 通过。
- 持久化后回归测试：**44 项 server tests 通过**，另有 **2 项菜单测试通过**（合计 46）；服务端构建和客户端类型检查通过。
- 数据库保存的 `1010` 文档为 `bd-4af50595-ae63-4241-8233-63c193b8fbdc`，版本 1，status `draft`，快照 IR status `draft`，outputMode `pending_review`。未执行人工 Confirm。
- 浏览器端 UI 仍未实测：Computer Use browser host unavailable，不能确认列表可视呈现；Prisma 读取已证明后端保存及版本历史正常。
