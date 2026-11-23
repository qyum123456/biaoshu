# 企业化差距清单与数据模型草案

状态：源码盘点与设计草案；除文末所述第一轮认证加固外，本文所列新数据模型和业务能力均未实现。盘点日期：2026-11-02。

## 范围与现有架构

- 主项目是本仓库 `OpenBidKit-Yibiao-Web`。`client/` 为 React 19、Vite 7；`server/` 为 Fastify 5、Prisma 6、PostgreSQL。浏览器经 `/api` 调用服务端，任务进度经 SSE 推送。
- 已有手机号注册与审批、登录、全局 `admin/user`、模块开关、项目 CRUD 和按 `X-Project-Id` 的项目工作区；项目访问规则目前是所有者或全局管理员。
- 已有 PDF/DOCX 等文档解析、招标分析任务、大纲和章节生成、废标检查、重复检查、响应偏离表、企业资料抽取、AI/Agent 调用和 DOCX 导出。不能由模块名称推断这些流程已满足企业级准确性或稳定性要求。
- 依据：`server/src/index.ts`、`server/src/routes/auth.ts`、`server/src/routes/projects.ts`、`server/src/auth/middleware.ts`、`server/src/document/parser.ts`、`server/src/tasks/runners/`、`server/src/knowledge-base/`、`server/src/routes/export.ts`、`server/prisma/schema.prisma`。

## 差距清单

| 优先级 | 领域 | 源码现状 | 企业化缺口与验收方向 |
| --- | --- | --- | --- |
| P0 | 组织与隔离 | 无 Organization / Membership；全局管理员可见全部项目，知识库和资质素材全局共享 | 组织、项目和文件的读写均需按组织校验；跨组织访问返回拒绝；磁盘路径也需隔离 |
| P0 | 项目协作 | `Project.ownerId` 单人所有，其他用户无法作为项目成员协作 | 项目成员及项目角色；列表、详情、SSE、任务、导出统一授权 |
| P0 | 身份与权限 | JWT 含角色，原受保护入口只验签；模块权限为字符串列表 | 每次请求确认当前账号状态和角色；后续区分平台管理员、组织角色、项目权限 |
| P0 | 配置与密钥 | 已修改的两个 `.env.example` 曾含真实连接信息；`AppConfig` 是全局配置 | 示例文件仅保留占位符；实际密钥限运行环境；组织级模型配置须有明确作用域和密钥保护 |
| P0 | 数据变更 | 源码盘点时无版本化 migration；本轮已为全新空库建立并应用初始迁移 | 后续需建立数据回填、备份、校验与回滚方案；生产变更不应直接按开发库方式 push |
| P1 | 招标条款结构 | 招标分析和废标提取已有任务与存储，但缺统一的来源定位、人工确认和类型化条款实体 | 资格、废标、技术、商务、报价规则各可追溯到文件版本与页/块；保留原文、置信度、确认状态 |
| P1 | 知识检索 | 已有知识文档、块、候选条目和匹配流程；未发现 embedding/向量索引模型 | 组织隔离的检索索引、引用记录、版本失效与召回质量评估；不能把现有抽取等同于完整 RAG |
| P1 | 版本与审计 | 大纲节点可修改，任务状态主要保存当前值；无统一项目快照和操作事件表 | 不可变版本、审查所用版本、导出所用版本和关键操作审计，可还原历史 |
| P1 | 任务可靠性 | 任务调度与进度主要由单进程承担 | 持久化运行记录、幂等、重试和中断恢复；多实例部署前需外置队列/Worker |
| P1 | 导出 | 服务端有 `/api/export/word` 与 DOCX 构造器 | PDF 导出、导出产物留档、可复现模板版本与校验 |
| P2 | 运行运维 | 有日志和 AI 诊断记录 | 健康/就绪检查、指标、告警、备份恢复演练、数据保留策略 |
| P2 | Agent 运行环境 | 本机后端启动时提示缺少 `rg`、`fd`、`jq`，Agent 工具将降级 | 部署镜像需安装并验证运行时工具，加入就绪检查 |
| P2 | 质量门禁 | 前端类型检查通过；服务端当前有既存类型错误 | 建立可通过的服务端构建与核心业务集成测试，避免新增功能建立在失败门禁上 |

## 目标数据模型

下列为建议实体，不代表已在 Prisma 中存在。沿用现有 `User.id`、`Project.id` 的整数标识；新文档和事件可用不可预测的字符串 ID。

| 实体 | 关键字段与约束 | 关系/职责 |
| --- | --- | --- |
| Organization | `id`, `name`, `status`, `createdAt`, `updatedAt` | 企业租户；所有业务资源归属一个组织 |
| OrganizationMembership | `(organizationId,userId)` 唯一，`role`, `status`, `joinedAt` | 用户可加入多个组织；`owner/admin/member` 为组织角色，平台管理员另设权限 |
| Project | 增加 `organizationId NOT NULL`；保留 `ownerId` 作为创建人/负责人 | 项目属于一个组织；原 `projectCode` 暂保持全局唯一，后续再评估组织内编号 |
| ProjectMember | `(projectId,userId)` 唯一，`role`, `status` | 项目协作权限；成员必须先属于项目所在组织 |
| ProjectDocument | `id`, `organizationId`, `projectId`, `kind`, `currentVersionId` | 招标文件、投标文件和辅助材料的逻辑身份 |
| DocumentVersion | `id`, `documentId`, `versionNo`, `sha256`, `storageKey`, `parserVersion`, `status`, `uploadedById` | 原件与解析结果版本；同文档版本号唯一，内容不可原地覆盖 |
| SourceSpan | `id`, `documentVersionId`, `page`, `blockId`, `text`, `offsetStart`, `offsetEnd` | 条款、评分点、审查发现的原文证据位置 |
| Requirement | `id`, `projectId`, `type`, `title`, `originalText`, `sourceSpanId`, `confidence`, `reviewStatus` | 资格条件、废标条款、交付与格式要求；AI 输出必须可人工确认 |
| ScoreCriterion | `id`, `projectId`, `category`, `maxPoints`, `ruleText`, `sourceSpanId`, `reviewStatus` | 技术、商务、报价评分规则；报价公式可附结构化 JSON，但保留原文 |
| OutlineRevision / SectionRevision | `projectId`, `revisionNo`, `authorId`, `content`, `createdAt` | 已确认的大纲和章节快照；编辑产生新修订，不覆盖被审查/导出的版本 |
| KnowledgeDocument / KnowledgeChunk | `organizationId`, `documentVersionId`, `chunkText`, `sourceSpanId`, `embeddingVersion` | 组织私有知识库；现有知识表先回填组织归属，再扩展索引 |
| RetrievalEvidence | `projectId`, `sectionRevisionId`, `knowledgeChunkId`, `rank`, `score` | 记录生成时引用了哪些知识片段，便于追溯和重新生成 |
| ReviewRun / ReviewFinding | `projectId`, `revisionId`, `ruleType`, `severity`, `sourceSpanId`, `status` | 审查结果固定在输入版本上，人工复核状态独立存储 |
| TaskRun | `projectId`, `type`, `status`, `attempt`, `progress`, `startedAt`, `finishedAt`, `errorCode` | 历史任务与重试记录；不能只保存每项目每类型一条当前状态 |
| ExportArtifact | `projectId`, `revisionId`, `format`, `storageKey`, `sha256`, `templateVersion` | Word/PDF 产物与生成依据 |
| AuditEvent | `organizationId`, `projectId?`, `actorId`, `action`, `targetType`, `targetId`, `createdAt`, `metadata` | 关键写操作追加记录；禁止在 metadata 中保存密码、密钥和完整标书正文 |

### 不变量与迁移顺序

1. 先增加组织和成员关系及可空的组织归属列，建立一个历史组织并回填现有用户、项目和全局资料；记录行数与文件校验和。
2. 把项目列表、详情、SSE、任务、导出、知识库、素材/人员库及磁盘路径统一改为按组织授权；建立跨组织拒绝访问测试。
3. 在无遗留空值、无跨组织引用后，把组织归属设为必填并增加外键/复合唯一约束。再开放创建第二个组织。
4. 文件版本和条款证据先并行写入，核对旧工作区后迁移读路径；大纲、章节、审查、导出随后改为引用固定版本。
5. AI 模型配置先保持平台级，组织级配置必须另建明确作用域。组织管理员不能自然获得其他组织的数据或平台密钥。

## MVP 与文件级路线

MVP 首批交付：组织与项目权限隔离、项目协作、招标文件版本上传和解析、资格/废标/评分点提取及人工确认、大纲编辑、章节生成与编辑、可追溯知识引用、基础审查、Word 导出、任务进度和关键操作审计。PDF、完善的向量检索、完整监控与多实例 Worker 后续分阶段完成；这些仍是最终产品必需项。

| 阶段 | 主要文件/模块 | 验收重点 |
| --- | --- | --- |
| 1 认证加固 | `server/src/auth/middleware.ts`、`server/src/auth/middleware.test.ts`、`.env.example`、`server/.env.example` | 停用/待审/初始改密账号的旧 JWT 失效，角色变更即时生效；模板不含真实密钥 |
| 2 组织模型与迁移 | `server/prisma/schema.prisma`、`server/prisma/migrations/`、`server/src/db/` | 历史数据可回填，迁移可重复部署，行数和引用校验通过 |
| 3 统一授权 | `server/src/auth/`、`server/src/routes/projects.ts`、`events.ts`、知识库/素材/任务/导出路由 | 服务端端到端跨组织与项目权限测试通过 |
| 4 文件与条款 | `server/src/document/`、`server/src/tasks/runners/bid-analysis.ts`、`rejection-items-extraction.ts`、新增条款模块 | 文件版本、原文位置、人工确认均可追溯 |
| 5 知识与生成 | `server/src/knowledge-base/`、`server/src/tasks/runners/`、`server/src/technical-plan/` | 组织私有检索、引用证据、大纲/章节版本与生成记录 |
| 6 审查与交付 | `server/src/rejection-check/`、`response-deviation/`、`export/`、`client/src/features/` | 审查绑定版本，Word/PDF 产物留档，操作日志可查询 |

## 交付风险

- 本仓库 `LICENSE` 声明 AGPL-3.0-only，`NOTICE` 和 `docs/AGPL-COMPLIANCE.md` 列出了归属与网络交互场景。商业化部署前必须完成许可证及依赖审查；品牌修改不能消除上游许可义务。
- 已有知识库和资质数据在数据库及磁盘上均为全局共享；只在 `Project` 增加 `organizationId` 不足以实现租户隔离。
- 当前本机已连接 `192.168.3.121:8003/pg_db`。在确认数据库没有业务表后，已应用 `20261102071015_initial_schema`；现有 58 张表（含 Prisma 迁移表）、1 个强制首次改密的管理员、22 条提示词和 13 篇使用文档。仍需制定数据备份与后续迁移回滚流程；不要删除 `pg_data` 卷。
- 服务端全量 TypeScript 检查已有多个与第一轮修改无关的错误；在后续功能开发前应建立可重复的基线并逐步清零。
