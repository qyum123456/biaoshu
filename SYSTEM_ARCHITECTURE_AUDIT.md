# 标书智能体系统全面架构审查与技术摸底

> 本次为只读审查。审查期间未修改业务代码、数据库结构、配置或依赖；只新建本报告。结论按“已确认 / 部分确认 / 未发现”区分，依据为当前工作区代码。

## 1. 项目概况

项目是 React + Fastify + Prisma + PostgreSQL 的 Web 标书生成系统，保留了从桌面 Electron 迁移的任务和 Agent 契约。技术方案主链路为：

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

该链路实际主要生成“技术方案 Word”。废标检查、查重、响应与偏离表、知识库、企业资质/人员库和导出模板是并列模块。当前未发现一个把商务标、技术标、报价标、资格附件、原始固定表单统一组装的完整文档编排引擎。

主要入口：

- 后端：server/src/index.ts、server/src/routes/technical-plan.ts、server/src/routes/tasks.ts、server/src/tasks/service.ts。
- 前端：client/src/app/AppRouter.tsx、client/src/features/technical-plan/pages/TechnicalPlanHome.tsx。

## 2. 技术栈

| 分类 | 实际技术 | 用途 | 代码位置 |
|---|---|---|---|
| 前端 | React 19、TypeScript、Vite | Web UI | client/package.json |
| 请求/状态 | Axios、TanStack React Query、SSE | API、任务进度 | client/src/shared/api |
| 后端 | Node.js、TypeScript、Fastify 5 | HTTP、SSE、任务 | server/src/index.ts |
| ORM/数据库 | Prisma 6、PostgreSQL | 持久化 | server/prisma/schema.prisma |
| 文件存储 | 本地文件系统 | Markdown、图片、工作区、模板文件 | server/src/document/paths.ts |
| 文档解析 | mammoth、pdf-parse、pdfjs-dist、xlsx、Turndown、Cheerio | Word/PDF/Excel/HTML/Markdown 转 Markdown | server/src/document |
| MinerU | HTTP API | OCR、公式、复杂表格 | server/src/document/mineru.ts |
| Word 生成 | docx npm 包 | 直接生成 DOCX | server/src/export/docxBuilder.ts |
| Agent | @earendil-works/pi-coding-agent、pi-ai | Pi Runtime | server/src/agent |
| 可选运行时 | OpenCode 二进制 sidecar | Agent 兼容回退 | server/src/agent/runtimeService.ts |
| 模型 | OpenAI-compatible HTTP | 文本模型 | server/src/ai/service.ts |
| 部署 | PM2、Nginx | 进程、反向代理 | deploy/、docs/DEPLOYMENT.md |

未发现 Redis、Kafka、RabbitMQ、向量数据库、python-docx、docxtpl、Java POI。LibreOffice/Word/WPS 只出现在旧 Office 文件解析转换路径。

## 3. 目录和模块

~~~text
client/src/app                  路由、菜单、项目上下文
client/src/features/technical-plan 技术方案工作流
client/src/features/export-format  导出模板
client/src/features/knowledge-base 知识库
client/src/features/asset-library  工具/公司/人员资产
client/src/features/personnel      人员证书
client/src/features/rejection-check 废标检查
client/src/features/duplicate-check 查重
client/src/features/response-deviation 响应偏离表
server/src/tasks                 任务服务和 runner
server/src/ai                    普通模型、队列、重试
server/src/agent                 Pi/OpenCode、AI proxy
server/src/document              上传和解析
server/src/technical-plan        方案状态和数据库映射
server/src/knowledge-base        知识库
server/src/templates             导出模板
server/src/export                DOCX/图片/Mermaid
server/src/prisma                schema 和迁移
~~~

## 4. 系统架构

~~~mermaid
flowchart LR
  UI[React UI] -->|HTTP/SSE| R[Fastify Routes]
  R --> T[TaskService]
  T --> W[Task Runners]
  W --> A[普通 aiService]
  W --> G[可选 AgentService]
  A --> M[设置中的文本模型]
  G --> P[Pi Runtime]
  G --> O[可选 OpenCode Server]
  P --> AP[Agent AI Proxy]
  O --> AP
  AP --> M
  W --> S[TechnicalPlanStore]
  S --> DB[(PostgreSQL)]
  S --> FS[项目 Markdown/文件]
  W --> KB[KnowledgeBase]
  KB --> KFS[知识库文件]
  UI --> X[Export API]
  X --> D[docxBuilder]
  D --> DOCX[DOCX]
~~~

前端通过 client/src/shared/api 调用 /api；任务状态由 SSE 推送。TaskService 维护项目内存任务、数据库任务、暂停/恢复、SSE 和崩溃恢复。真实 runner 注册于 server/src/tasks/runners/index.ts：

1. bid-section-extraction
2. bid-analysis
3. outline-generation
4. global-facts-generation
5. content-generation
6. rejection-items-extraction
7. rejection-check-run
8. duplicate-analysis
9. response-deviation-generation

## 5. 文件上传和解析

入口：

- server/src/routes/technical-plan.ts：import-tender-document、import-original-plan-document。
- server/src/document/multipart.ts。
- server/src/document/parser.ts。
- server/src/document/doc2markdown/convert.mjs。
- server/src/document/mineru.ts。
- server/src/technical-plan/store.ts：importTenderDocument、importOriginalPlanDocument。

支持扩展名：

~~~text
.txt .md .markdown .docx .pdf .doc .wps .xls .xlsx
~~~

流程：

1. multipart 写入临时目录；
2. 最多 3 个解析 worker；
3. 根据文件解析设置决定本地或 MinerU；
4. MinerU 失败且本地支持时回退本地；
5. 统一生成 Markdown，计算字符数和 SHA-256；
6. 技术方案把 Markdown 写入项目工作区，并把路径、hash、字符数、解析器标签写入 TechnicalPlanMeta。

ParseDocumentResult 实际结构：

~~~ts
{
  markdown: string,
  parserLabel: string,
  chars: number,
  hash: string,
  fallbackToLocal: boolean,
  images?: Array<{name: string, data: Buffer}>
}
~~~

解析保留了文本、标题层级和 Markdown/HTML 表格内容；知识库可保留图片。未发现统一的页码、坐标、合并单元格、页眉页脚、分节符、签章坐标结构。因此它是内容理解格式，不是原文档版式模型。

## 6. 招标文件解析 bid-analysis

入口：

- server/src/tasks/runners/bid-analysis.ts::runBidAnalysisTask。
- server/src/tasks/utils/bidAnalysis.ts。
- server/src/prompts/store.ts。

任务包括：

- projectOverview、techRequirements、projectInfo、partAInfo、deliveryAndServiceRequirements；
- procurementList、responseFileRequirements、responseFormatRules、fixedBidDocumentFormat；
- agentInfo、keyInfo、marginInfo、qualificationReview、complianceCheck；
- openBid、evaluationBid、businessScoring、discardedBids、signingProcess、terminationCondition。

required 的核心任务是前五项。运行顺序：

1. 读取 DB Prompt Catalog；
2. 读取项目 Markdown；
3. 按 context_length_limit 分段；
4. 先单独执行 projectOverview；
5. 其余项 Promise.all 并发；
6. 多段先逐段提取，再调用合并模型；
7. 写入 bidAnalysisTasks，并同步 projectOverview、techRequirements；
8. required 项缺失则任务 error。

调用关系：

~~~text
runBidAnalysisTask
→ runBidAnalysisPromptTask
→ runSingleBidAnalysisPromptTask
→ aiService.chat
~~~

JSON 任务使用 response_format=json_object。普通模型路径已确认，未调用 Agent。

### 6.1 响应文件要求

responseFileRequirements 输出 Markdown，提取文件组成、技术/商务/报价/资格材料、签章、密封、装订、递交、偏离表和附件要求。

### 6.2 标书格式规范（自动）

responseFormatRules 输出 JSON，Prompt 要求提取：

~~~json
{
  "paper_size": "",
  "orientation": "",
  "body_font": "",
  "body_size": "",
  "heading_font": "",
  "heading_size": "",
  "line_spacing_multiple": "",
  "first_line_indent_chars": "",
  "margin_top_cm": "",
  "margin_bottom_cm": "",
  "margin_left_cm": "",
  "margin_right_cm": "",
  "heading_level1_page_break_before": "",
  "page_number_required": "",
  "numbering_rule": "",
  "evidence": []
}
~~~

它是格式规则提取，不是完整模板。

### 6.3 固定投标文件格式

fixedBidDocumentFormat 的 Prompt 会扫描整份文件任意位置，识别：

- 总称、文件部分和顺序；
- 技术/商务/报价/资格；
- 附件、表格字段、占位符；
- 必填/选填/条件性；
- 签字栏、盖章栏；
- 文件名、份数、密封、上传、递交；
- 原文依据、unresolved_items。

**已确认：**模型可以输出这类 JSON 并在解析页面展示。  
**未发现：**固定 TypeScript 类型、独立 Prisma 表、字段级 schema 校验、表格合并关系、页码/坐标、签章位置、直接驱动 DOCX 的调用。

因此当前是“固定格式文本/JSON 抽取”，不是“可执行投标文件模板”。

## 7. 目录生成 outline-generation

入口：

- server/src/tasks/runners/outline-generation.ts。
- server/src/tasks/utils/outlineGenerationHelpers.ts。
- technicalProposalStructure.ts、proposalStructureCoverage.ts。

普通技术方案：

~~~text
读取 STEP02
→ 识别技术响应方案结构
→ 提取评分大类
→ 生成一级目录
→ 生成二/三级目录
→ 知识库补充
→ 最终 gate
→ 保存目录
~~~

已有方案扩写：

- 读取 originalPlanMarkdown；
- Agent 模式且 agentService.runTask 可用时，调用 extractOriginalOutlineWithAgent；
- Agent 失败回退普通模型 extractOriginalOutline；
- original-only 直接使用旧目录；
- ai-complement 通过 expansionComplementWorkflow 补齐；
- 后续仍进行知识库补充和最终 gate。

目录普通模型调用包括评分大类、一级/二级/三级目录、知识库补充、采购镜像和 JSON 修复。Agent 只在原方案目录提取、特定最终修复和 requestQuestion 场景参与。

目录持久化：

- TechnicalPlanOutlineNode：树节点、parentNodeId、level、title、sourceRequirementId、knowledgeItemIdsJson、content、isMirror、contentMode；
- TechnicalPlanContentSection：章节状态；
- TechnicalPlanContentPlan：章节计划 JSON。

## 8. 全局事实 global-facts-generation

入口：

- server/src/tasks/runners/global-facts-generation.ts。
- server/src/tasks/utils/globalFactsHelpers.ts。

四阶段：

1. 招标 Markdown 分段抽取；
2. 知识库分段补充；
3. 扩写模式下原方案分段补充；
4. 最终统一整理和最低质量校验。

实际结构是组：

~~~ts
{
  id: string,
  title: string,
  content: string,
  updated_at?: string
}
~~~

数据库为 TechnicalPlanGlobalFactGroup(projectId, groupId, title, content, sortOrder, timestamps)。

**已确认：**

- 使用招标 Markdown、STEP02、目录、知识库和原方案；
- 有最低质量校验；
- 最终阶段失败时保留上一阶段结果；
- 记录 degraded、fallback_stage、warnings。

**未发现：**

- 字段级来源 document/block/page；
- 原文引用；
- 置信度；
- 字段优先级；
- 字段级冲突表；
- 自动阻止模型生成未经确认企业信息。

## 9. 正文生成 content-generation

入口：

- server/src/tasks/runners/content-generation.ts。
- server/src/tasks/utils/contentGenerationHelpers.ts。
- server/src/technical-plan/store.ts。

真实阶段：

~~~text
内容计划
→ 恢复原方案材料
→ 小节生成
→ 小节并发工作池
→ 小节字数调整
→ 全文字数上下限
→ 原方案覆盖审计
→ 一致性审计
→ 表格处理
→ 最终校验
~~~

正文以目录 nodeId 关联：

- TechnicalPlanOutlineNode.content：正文缓存；
- TechnicalPlanContentSection：状态、错误、时间；
- TechnicalPlanContentPlan.planJson：计划、版本、表格要求。

已确认：

- 每个叶子小节独立生成；
- 独立状态；
- 失败重试和单章节重生成；
- 暂停/继续；
- 项目写入队列；
- 生成前预算、超限精简、不足补写；
- 保存中间快照。

来源限制：

- contentMode/contentModeNote 可粗略标识模式；
- 没有段落级来源；
- 没有统一区分招标原文、知识库、企业资料、AI、人工编辑；
- 表格要求不是独立文档块模型。

contentGenerationHelpers.ts 中 shouldUseAgentForMessages() 当前返回 false，因此正文主循环走普通 aiService；Agent 只在显式覆盖修复/一致性修复分支使用。

## 10. 原方案覆盖与一致性

原方案覆盖：

- 普通：runOriginalPlanCoverageAuditIfEnabled；
- Agent：runAgentOriginalCoverageRepairIfEnabled；
- Agent 工作区预置 technical-plan.md 和来源文件，可多轮读写，再读回和校验。

一致性：

- 输入正文、全局事实、STEP02 和目录；
- 检查项目名、地点、人员、数量、工期、技术参数、设备、服务承诺；
- 普通路径输出 patch 并应用；
- Agent 路径由 Agent 多轮修改 technical-plan.md。

未发现字段级事实图和完整版本回滚模型。

## 11. 表格处理

当前有四类表格：

1. 招标原始文件转成的 Markdown/HTML 表格；
2. AI 正文 Markdown/HTML 表格；
3. 响应偏离表自身的结构化行；
4. DOCX 导出生成的 Word Table。

正文中存在 removeTablesBeforeIllustration()，说明表格可能在指定阶段被删除/整理。它不是固定投标表单保真器。

DOCX 导出支持：

- Markdown/HTML table；
- colspan；
- 固定布局、边框、表头/首列/正文样式；
- checkbox/task list；
- 章节框架表格。

未发现或不完整：

- 通用 rowspan 还原；
- 原始合并关系、列宽、行高和坐标；
- 签字盖章位置；
- 固定表格字段绑定企业资料；
- 商务/报价/人员/业绩表统一 schema；
- 原表格保真模式。

结论：当前是“内容表格渲染”，不是“固定表单引擎”。

## 12. AI、Agent 和 Proxy

普通路径：

~~~text
Runner → ctx.aiService → chat/collectJsonResponse → 文本模型
~~~

Agent 路径：

~~~text
Runner → agentService.runTask
       → Pi Runtime（默认）或 OpenCode Runtime
       → AI proxy
       → 设置中的文本模型
~~~

| 功能 | 调用 | Agent |
|---|---|---|
| 招标解析 | aiService.chat | 否 |
| 目录 | collectJson；扩写旧目录可 Agent | 部分 |
| 全局事实 | 分段/合并 collectJson | 否 |
| 正文 | chat/collectJson | 主流程否 |
| 字数调整 | 普通模型 | 否 |
| 覆盖检查 | 普通或 Agent | 按配置 |
| 一致性 | 普通 patch 或 Agent | 按配置 |
| 表格处理 | 本地 Markdown/HTML→DOCX | 否 |
| Word 导出 | 本地 docxBuilder | 否 |

ai/service.ts 提供 OpenAI-compatible 请求、stream/normal、JSON、超时、重试、队列和诊断。配置来自 AppConfig/文本模型 profile，包括 base URL、模型名、上下文长度、并发、请求模式和队列上限。

aiProxy.ts 仅为 Agent 代理层，负责模型名、密钥、SSE、usage、超时、日志和活动事件。

index.ts 默认 YIBIAO_AGENT_RUNTIME=pi。只有显式设为 opencode 且配置 YIBIAO_OPENCODE_BIN 时才启动 OpenCode Server sidecar。当前主流程不是“全部 Agent”。

## 13. 数据库和数据流

核心 Prisma 模型：

- User/users：账号和权限；
- Project/projects：项目、投标主体、状态、lastExportedAt；
- AppConfig/UserConfig：平台和用户配置；
- ExportTemplate：导出模板配置和可选 DOCX 文件；
- TechnicalPlanMeta：Markdown 路径、分析配置、工作流、目录/正文运行态；
- TechnicalPlanTask：项目/type 任务状态；
- TechnicalPlanBidItem：招标解析项；
- TechnicalPlanReferenceDoc：项目引用知识文档；
- TechnicalPlanOutlineNode：目录树和正文；
- TechnicalPlanContentSection/Plan：正文状态和计划；
- TechnicalPlanGlobalFactGroup：全局事实组；
- KnowledgeFolder/Document/Block/CandidateItem/Item/ItemBlock/Report/DocumentStep/MatchBatch：知识库；
- AssetItem、PersonnelProfile、PersonnelCertificate：企业资产和人员证书；
- DuplicateCheck*、RejectionCheck*、ResponseDeviation*：独立检查/响应模块；
- PromptTemplate：Prompt 管理；
- AiDiagnosticRun/Attempt：模型诊断。

核心流：

~~~mermaid
flowchart TD
  A[招标文件] --> B[Markdown/hash]
  B --> C[TechnicalPlanMeta和工作区]
  C --> D[bid-analysis]
  D --> E[BidItems]
  E --> F[OutlineNodes]
  F --> G[GlobalFactGroups]
  F --> H[ContentSections/Plans]
  G --> H
  H --> I[覆盖/一致性/表格]
  I --> J[DOCX]
  K[Knowledge tables+files] --> F
  K --> G
~~~

数据库保存最新状态、任务日志、运行态和 hash。文件系统保存 Markdown、图片、知识库源文件、Agent 工作区和上传模板文件。未发现完整目录/正文/导出版本历史表或固定投标组件表。

## 14. 企业知识库和资料

知识库流程：

~~~text
源文件
→ Markdown
→ blocks
→ candidate items
→ final KnowledgeItem
→ item-block 关联
→ match/report
~~~

支持知识条目、摘要、来源文件、块路径、批次匹配和引用到目录/全局事实。

未发现 embedding、向量数据库或通用语义检索服务。

AssetItem 可分 tool/company/personnel library，文件是 JSON 元数据加本地文件。PersonnelProfile/PersonnelCertificate 管理人员和证书。**未发现**它们自动填入投标函、人员表、业绩表、资质附件或 fixedBidDocumentFormat。

结论：企业资料可管理和人工引用，尚不是自动填表引擎。

## 15. Word 导出和模板

入口：

- 前端 TechnicalPlanHome.tsx；
- server/src/routes/export.ts：POST /export/word；
- server/src/export/service.ts::exportWordToBuffer；
- server/src/export/docxBuilder.ts::buildDocxResult。

流程：

~~~text
前端 outline + export_format
→ export route 补项目编号/名称
→ exportWordToBuffer
→ buildDocxResult
→ docx Packer.toBuffer
→ attachment 下载
~~~

技术：

- Markdown→HTML；
- Cheerio 遍历；
- HTML→Paragraph/Table/ImageRun；
- docx Packer 输出。

支持的全局排版：

- A4/A3/A5/B4/B5/Letter/Legal/16K；
- 横竖向；
- 全局页边距；
- 正文和标题字体字号、颜色；
- 行距、段距、首行缩进；
- 标题编号、一级标题分页；
- 页眉、页脚、页码；
- 表格边框/宽度/颜色；
- 图片和 Mermaid；
- 章节框架表格。

模板：

- ExportTemplate 存配置 JSON；
- 支持用户/共享模板；
- 支持上传 DOCX；
- docxStyleImport.ts 从 styles.xml/document.xml 导入 Normal、Heading1–6、页面方向和首个 section 页边距；
- 不导入完整模板结构。

关键限制：

- buildDocxResult 只创建一个 DOCX section；
- 没有章节级页边距、页眉/页脚、页码；
- 没有商务标/技术标/报价标分节；
- 没有 fixedBidDocumentFormat→DOCX；
- 没有原始固定表格保真；
- 没有企业字段绑定；
- 没有暗标违规检测；
- 没有 DOCX→PDF→视觉验收链。

## 16. 前端流程

页面和接口：

| 用户动作 | 页面 | 接口/任务 |
|---|---|---|
| 创建项目 | Dashboard/ProjectSummary | projects |
| 上传标书 | DocumentAnalysisPage | import-tender-document |
| 上传原方案 | DocumentAnalysisPage | import-original-plan-document |
| 标段识别 | TechnicalPlan | start-bid-section-extraction |
| 招标解析 | BidAnalysisPage | start-bid-analysis |
| 目录 | OutlineEditPage | start-outline-generation、outline save |
| 全局事实 | GlobalFactsPage | start-global-facts-generation、global-facts save |
| 正文 | ContentEditPage | start-content-generation、chapter-content |
| 模板 | MyTemplates/ExportFormat | templates CRUD/upload |
| 导出 | TechnicalPlanHome | export/word |
| 查重/废标 | 对应页面 | 独立任务 |
| 响应偏离 | Workbench | response-deviation |

用户可手动修改目录、事实、正文和模板配置。固定投标格式结果目前主要是查看和核对，没有完成表单级编辑/绑定/组装。

## 17. 已实现能力

- 多格式上传、Markdown 化、MinerU/本地回退；
- 招标解析、分段/合并/JSON 修复；
- 评分驱动目录；
- 原方案扩写、知识库补目录；
- 全局事实分段、补充、降级；
- 小节正文、预算、精简、补写、暂停、恢复、重试；
- 原方案覆盖审计；
- 一致性审计；
- Markdown/HTML 表格转 DOCX；
- 图片/Mermaid 转 DOCX；
- 用户导出模板和有限 DOCX 样式导入；
- 废标检查、查重、响应偏离表；
- Pi Agent 自检和特定 Agent 修复。

## 18. 部分实现能力

- 固定投标文件格式：已抽取，未执行；
- 原始表格保留：内容可重建，版式不保真；
- 企业资料：可管理，未自动填表；
- Word 模板：样式可配置，非完整组件模板；
- Agent：特定场景使用，主流程非全 Agent；
- contentMode：字段已有，但 template-fill 等未形成完整执行闭环。

## 19. 未发现的能力

- 动态投标文件组件树/模板引擎；
- fixedBidDocumentFormat 到 DOCX 编译器；
- 原始表格合并、列宽、签章位置保真；
- 商务/技术/报价/资格统一组装；
- 章节级 section 排版；
- 技术暗标独立规则和违规检测；
- 企业字段自动映射；
- 段落级来源追溯；
- DOCX/PDF 视觉验收；
- 导出版本历史。

## 20. 潜在问题

### P0：固定格式只抽取，不执行

涉及 bidAnalysis.ts、technical-plan/store.ts、docxBuilder.ts。导出器只接收 outline 和 export_format，未发现固定格式结果进入导出。影响：能说明“要交什么”，不能按原格式自动生成。

### P0：原始表格结构丢失风险

解析统一压成 Markdown/HTML，数据库没有表格结构表。合并单元格、列宽、签章栏、页内位置不能可靠恢复。

### P0：完整投标文件与技术方案耦合

export payload 核心是 outline，天然偏向技术方案 Word，无法表达商务/报价/资格组件。

### P1：事实无字段级来源和优先级

GlobalFactGroup 只有 id/title/content，缺少 source/page/confidence/precedence，难以审计冲突。

### P1：企业资料无自动填表闭环

资产、人员、证书能管理，但没有表格字段映射、候选确认和附件组装。

### P1：单 section 导出限制多布局

一个 DOCX section 不能可靠表达商务标/技术标/暗标的独立页面规则。

### P1：缺少导出视觉验收

未发现 DOCX→PDF→截图检查、字体检查、溢出检查和暗标扫描。

### P2：多套 JSON/Markdown 数据形状并存

DB snake/camel 混合，模型结果 Markdown/JSON 字符串，后续模板引擎消费成本高。

### P2：Agent 与普通模型边界易误解

设置页同时显示 Agent、OpenCode、AI proxy，但默认 Pi，主流程多数普通模型。

## 21. 关键代码索引

- 工作流：server/src/tasks/service.ts、server/src/tasks/runners/*.ts。
- Prompt/目录/事实/正文：server/src/tasks/utils/bidAnalysis.ts、outlineGenerationHelpers.ts、globalFactsHelpers.ts、contentGenerationHelpers.ts。
- 解析：server/src/document/parser.ts、multipart.ts、mineru.ts、doc2markdown/convert.mjs。
- AI/Agent：server/src/ai/service.ts、requestQueue.ts、retry.ts、agent/piRuntimeService.ts、runtimeService.ts、aiProxy.ts。
- 数据：server/prisma/schema.prisma、server/src/technical-plan/store.ts、knowledge-base/store.ts。
- 导出：server/src/routes/export.ts、export/service.ts、export/docxBuilder.ts、templates/store.ts、templates/docxStyleImport.ts。
- 前端：TechnicalPlanHome.tsx、DocumentAnalysisPage.tsx、BidAnalysisPage.tsx、OutlineEditPage.tsx、GlobalFactsPage.tsx、ContentEditPage.tsx、ExportFormatPage.tsx。

## 22. 需要人工确认

1. 生产是否设置 YIBIAO_AGENT_RUNTIME=opencode；代码默认 Pi。
2. 生产是否安装 LibreOffice/Word/WPS；决定 .doc/.wps。
3. MinerU 实际返回是否含页码、合并单元格和坐标；当前代码主要消费 Markdown/图片。
4. fixedBidDocumentFormat 真实 JSON 是否稳定；代码无强类型 schema。
5. responseFormatRules 是否在运行中自动回写模板；静态代码只确认提取。
6. removeTablesBeforeIllustration 在生产设置下具体删除范围。
7. template_file_path 实际目录和备份/隔离策略。
8. Windows/Office 中的真实分页、字体、跨页效果。
9. 真实招标文件的 rowspan、文本框、浮动签章、页眉页脚、分节。
10. 当前工作区大量未提交变更的归属版本；本报告审查当前工作区，不把差异归因于本任务。

## 23. 下一阶段改造前需要确认的关键问题

1. **是否真正具备动态解析投标格式？**  
   部分具备：能抽取文本/JSON，不能执行完整文档组装。

2. **固定格式是否已转换为可执行模板？**  
   没有。当前是模型结果，不是版本化、可校验、可编译 IR。

3. **固定表格能否保留原始结构？**  
   不能可靠保留；只能重建普通内容表格。

4. **Word 是否支持章节级排版？**  
   不支持完整章节级 section 排版。

5. **商务标和技术标能否不同排版？**  
   当前不能在一个完整 DOCX 中可靠实现。

6. **内容生成与文档生成是否解耦？**  
   部分解耦；缺少通用文档中间表示，导出仍绑定技术方案 outline。

7. **企业资料能否自动填固定表格？**  
   当前不能确认已实现；静态代码显示没有完整闭环。

8. **最值得新增的模块？**  
   版本化的 Bid Document IR（投标文档中间表示）+ 模板编译引擎。

9. **应保留的模块？**  
   解析回退、bid-analysis、outline、global-facts、content-generation、TechnicalPlanStore、knowledge-base、企业资料底座、AI 队列/诊断、Pi Agent、docx 基础渲染。

10. **应调整的模块？**  
    fixedBidDocumentFormat schema、表格/表单模型、企业字段映射、全局事实 provenance、docx section 编译器、导出视觉校验、版本和审计。

## 24. 最终结论

当前项目已经是功能较完整的技术方案生成平台，但还不是完整的动态投标文件编排平台。主要缺口集中于：

~~~text
格式抽取
→ 可执行投标文档 IR
→ 企业资料绑定
→ 固定表单/表格保真
→ 商务/技术/报价/资格组装
→ 分节排版
→ DOCX/PDF 校验
~~~

报告文件：SYSTEM_ARCHITECTURE_AUDIT.md

