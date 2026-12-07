// 移植自 client/electron/services/bidAnalysisTask.cjs（行 1-254）。
// 招标解析的共享基础设施：稳定 system prompt、单段/多段抽取调用、分段合并。
// 被 runner #58（rejection-items-extraction，仅用 discardedBids 任务）和
// runner #61（bid-analysis，18 项抽取）复用。
//
// 多段：长招标文件按 aiService.getConfig() 的 context_length_limit 切段，
// 每段独立 AI 调用后用 mergeSegmentedAiResults 再发一次 AI 合并。
// 常见招标文件 < 128k，通常 1 段直出，走 runSingleBidAnalysisPromptTask。
import { splitUserTextByContextLimit } from '../../document/userTextSplitter';
import {
  expandBidAnalysisTaskIds,
  isBidAnalysisProductRequired,
  applyBidAnalysisProductPolicy,
} from '../../../../shared/bidAnalysisPolicy.mjs';
import { isToolCallShapedBidAnalysisContent } from '../../../../shared/bidAnalysisContent.mjs';
import { mergeSegmentedAiResults } from './segmentedAiResultMerger';
import type { DesktopAiService } from '../types';

export const stableSystemPrompt = `你是专业的投标资料分析助手。请严格基于用户提供的上下文完成提取和总结。

通用要求：
1. 保持信息全面、准确，优先使用用户提供上下文中的内容；除非具体任务明确要求或允许根据经验补充，否则不要自行编造
2. 如果上下文没有提及，明确写“没有提及”
3. 只输出最终结果，不输出过程、提示语或客套话
4. 始终使用简体中文
5. 不要输出工具调用、检索路径、函数调用或 <escape> 包裹；禁止输出 path、/files/search、search_query、api_tool_source 这类内容`;

export interface BidAnalysisTaskSpec {
  id: string;
  label: string;
  required: boolean;
  output: 'markdown' | 'json';
  description: string;
  prompt: () => string;
}

// 单项解析状态（bidAnalysisTasks map 的值形状）。
export interface BidAnalysisItem {
  id: string;
  label: string;
  status: 'idle' | 'running' | 'success' | 'error';
  content: string;
  error?: string;
}

// 概念边界 + 4 段输出格式（招标文件中明确提到的/此类标书还可能涉及的 × 无效投标/废标项）。
// 逐字对齐桌面 buildInvalidBidAndRejectionItemsPrompt（bidAnalysisTask.cjs:35-68）。
export function buildInvalidBidAndRejectionItemsPrompt(): string {
  return `任务：提取并分析招标文件中的“无效投标”和“废标项”。

概念边界：
1. “无效投标”指投标人、投标文件、签章密封、递交时间、报价、保证金、资格条件、实质性响应等原因导致投标被认定为无效、否决、不予受理或按无效响应处理的情形。
2. “废标项”指可能导致项目废标、采购失败、重新招标、终止评审、有效投标人不足或实质性响应不足的条款或风险项。
3. 招标文件使用“否决投标”“投标无效”“不予受理”“无效响应”“重大偏差”“实质性偏离”“废标情形”等同义表达时，也要按上述边界归类。

输出要求：
1. 必须明确区分“无效投标”和“废标项”。
2. “招标文件中明确提到的”只能提取招标文件中明确出现或同义表达的内容，尽量保留招标文件中的关键句；如果没有提及，写“招标文件未提及”。
3. “此类标书还可能涉及的”需要根据你的经验，补充招标文件中未明确提及、但结合本招标文件类型和招投标经验判断非常重要的高风险遗漏项。
4. 不要罗列所有常见可能项，不要输出泛泛的通用清单；每个小节最多输出 3-5 条。
5. 不要使用表格，使用 Markdown 列表。
6. 仅输出下方格式，不要输出解释、过程或额外段落。
7. 不要输出三重引号、代码块标记或其他格式包裹符。

输出格式：
# 招标文件中明确提到的

## 无效投标
- ...

## 废标项
- ...

# 此类标书还可能涉及的

## 无效投标
- ...

## 废标项
- ...`;
}

export const discardedBidsTask: BidAnalysisTaskSpec = {
  id: 'discardedBids',
  label: '无效标与废标项',
  required: false,
  output: 'markdown',
  description: '投标无效、废标相关风险项。',
  prompt: buildInvalidBidAndRejectionItemsPrompt,
};

// JSON 类任务的统一模板（cjs:19-33）。
function jsonTask(title: string, goals: string, outputJson: string): string {
  return `任务：${title}

目标：${goals}

约束：
1. 输出格式必须为 JSON。
2. 严格按照以下 JSON 格式输出，只修改 value，禁止修改 key 和结构。
3. 招标文件中没有的字段填充“没有提及”。
4. 原文已出现的信息必须写入对应字段；不要把本应写入字段的内容只放进 other_notes、evidence 或其他备注字段后，再把该字段留成“没有提及”。
5. other_notes / evidence 只用于无法归入既有字段的补充说明或出处摘录，不能替代字段取值。
6. 不要输出工具调用、检索路径、<escape> 包裹或其他非 JSON 外壳。

JSON 格式：
${outputJson}

仅输出 JSON，不要输出其他内容。`;
}

// 招标解析任务定义。必须项口径由 shared/bidAnalysisPolicy 覆盖：投标文件格式、资格性和符合性审查表、商务/技术/价格评分标准、技术要求；交货服务要求与项目概述等为非必须。
export const bidAnalysisTasks: BidAnalysisTaskSpec[] = [
  {
    id: 'projectOverview', label: '项目概述', required: false, output: 'markdown', description: '提取项目基本信息、背景目的、规模预算、时间安排、实施内容和技术特点等。',
    prompt: () => `任务：提取并总结项目概述信息。

请重点关注项目名称、基本信息、背景目的、规模预算、时间安排、实施内容、技术特点和其他关键要求。

工作要求：保持信息全面准确，尽量使用招标文件中的内容；只关注与项目实施有关的内容，不提取商务信息；直接返回整理好的项目概述。`,
  },
  {
    id: 'techRequirements', label: '技术评分标准', required: true, output: 'markdown', description: '提取技术评分项、权重分值、评分标准和招标文件中的位置。',
    prompt: () => `任务：提取技术评分信息，并按语义区分“技术评分项”和“技术评分要求”。

重点识别“技术评分”“评标方法”“评分标准”“技术参数”“技术要求”“技术方案”“技术部分”“评审要素”相关章节，不要提取商务、价格、资质等无关条目。

分类原则：
1. 技术评分项：指投标人需要在技术方案中一一响应、展开编写，并可对应形成技术方案章节的具体评分内容，例如方案类、措施类、团队类、实施类、服务类、保障类、运维类、应急类、检查类等评分内容。
2. 技术评分要求：指用于约束评分、解释评分、定义扣分或判定规则的通用规则或说明，例如符合性要求、偏离扣分规则、判定口径、适用范围说明、表后说明、通用评审规则等。
3. 判断依据是该内容是否要求投标人在技术方案中展开具体方案内容；如果不是具体方案内容，即使带有分值或扣分规则，也归入技术评分要求。
4. 若原文存在层级关系，请保持顺序和来源，不要自行合并不相关条款。

输出格式：

## 技术评分项

【评分项名称】：<招标文件描述，保留专业术语>
【权重/分值】：<具体分值或占比>
【评分标准】：<详细规则>
【数据来源】：<章节、条款、页码或表格位置>

## 技术评分要求

【评分要求名称】：<要求或规则名称>
【适用范围】：<适用于哪些评分项或评审环节>
【要求/判定口径】：<具体要求、解释、扣分或判定规则>
【数据来源】：<章节、条款、页码或表格位置>

若某一类没有内容，请保留对应标题并写“未提取到”。直接返回提取结果。`,
  },
  { id: 'projectInfo', label: '项目信息', required: false, output: 'json', description: '项目名称、编号、类型、预算和地址。', prompt: () => jsonTask('提取项目信息', '提取项目名称、项目编号、项目类型、项目预算、项目地址。', `{"project_name":"项目名称","project_number":"项目编号","project_type":"项目类型","project_budget":"项目预算","project_address":"项目地址"}`) },
  { id: 'partAInfo', label: '甲方信息', required: false, output: 'json', description: '招标人公司、地址、联系人和电话。', prompt: () => jsonTask('提取甲方信息', '提取公司名称、地址、联系人、联系电话。', `{"company_name":"公司名称","address":"地址","contact_person":"联系人","contact_phone":"联系电话"}`) },
  { id: 'deliveryAndServiceRequirements', label: '交货和服务要求', required: false, output: 'json', description: '实施周期、交付范围、地点、验收、质保、售后、响应、培训和文档要求。', prompt: () => jsonTask('提取交货和服务要求', '提取实施周期/工期/交付期限、交付范围、交付/实施地点、验收要求、质保期、售后服务要求、响应时限、培训要求、资料/文档交付要求。', `{"implementation_period":"实施周期/工期/交付期限","delivery_scope":"交付范围","delivery_location":"交付/实施地点","acceptance_requirements":"验收要求","warranty_period":"质保期","after_sales_service":"售后服务要求","response_time":"响应时限","training_requirements":"培训要求","documentation_requirements":"资料/文档交付要求"}`) },
  {
    id: 'procurementList', label: '采购清单', required: false, output: 'markdown', description: '采购内容、数量、规格参数、交付和验收要求。',
    prompt: () => `任务：提取招标文件、询比文件或采购文件中的采购清单/采购需求信息。

请从招标文件中识别与“采购清单、采购需求、采购内容、货物需求、服务内容、技术参数、规格要求、报价清单、分项报价、工程量清单”等含义相近的内容。

提取要求：
1. 优先保留招标文件中的表格、条目和字段含义，不要自行补充招标文件没有的信息。
2. 如果原文是表格，请尽量整理为 Markdown 表格；如果表格结构复杂，可以按“清单项 + 要求说明”的方式整理。
3. 如果不同章节分别描述采购内容、技术参数、数量、交付、验收、质保等要求，请合并整理，但要避免编造不存在的字段。
4. 字段名称不要求固定，按招标文件实际出现的信息组织，例如名称、规格型号、技术参数、单位、数量、预算/限价、交付地点、交付时间、验收要求、质保要求、备注等。
5. 如果没有找到明确采购清单，请说明“未找到明确采购清单”，并列出可能相关的采购需求段落摘要。
6. 只输出整理结果，不要输出分析过程。`,
  },
  {
    id: 'responseFileRequirements', label: '响应文件要求', required: false, output: 'markdown', description: '响应文件组成、格式模板、签章、递交和偏离表要求。',
    prompt: () => `任务：提取招标文件、询比文件或采购文件中关于响应文件/投标文件编制与提交的要求。

请识别与“响应文件、投标文件、报价文件、资格证明文件、商务响应、技术响应、偏离表、响应文件格式、投标文件格式、递交要求、签字盖章、密封上传”等含义相近的内容。

提取要求：
1. 按招标文件实际结构整理，不要强制套用固定模板。
2. 重点提取响应文件需要包含哪些部分，例如报价文件、商务文件、技术文件、资格证明、承诺函、授权委托书、响应表、偏离表、分项报价表等。
3. 如果招标文件提供了固定格式、表格或附件模板，请提取模板名称、用途、填写要求和关键字段。
4. 提取签字盖章、文件命名、装订/密封、上传格式、份数、递交截止时间、递交方式等要求。
5. 区分“必须提供”和“如适用/可选提供”的内容；如果招标文件没有明确区分，不要自行判断。
6. 不要生成供应商自己的最终响应文件，不要编造公司信息、报价、资质、承诺内容。
7. 如果没有找到明确响应文件要求，请说明“未找到明确响应文件要求”，并列出可能相关的投标/响应文件格式段落摘要。
8. 只输出整理结果，不要输出分析过程。`,
  },
  { id: 'responseFormatRules', label: '标书格式规范（自动）', required: false, output: 'json', description: '从响应文件要求中提取可自动应用到 Word 的纸张、页边距、字体、字号和行距规则。', prompt: () => jsonTask('提取可执行的标书格式规范', '从招标文件中提取投标文件/技术方案的页面、字体、字号、行距、缩进、标题分页、页码和目录编号要求。只提取招标文件明确写出的规则；没有明确规定的字段填“没有提及”。', `{"paper_size":"a4/a3/a5/16k/没有提及","orientation":"portrait/landscape/没有提及","body_font":"正文中文字体或没有提及","body_size":"正文中文字号或没有提及","heading_font":"标题字体或没有提及","heading_size":"标题字号或没有提及","line_spacing_multiple":"行距倍数或没有提及","first_line_indent_chars":"首行缩进字符数或没有提及","margin_top_cm":"上边距厘米或没有提及","margin_bottom_cm":"下边距厘米或没有提及","margin_left_cm":"左边距厘米或没有提及","margin_right_cm":"右边距厘米或没有提及","heading_level1_page_break_before":"true/false/没有提及","page_number_required":"true/false/没有提及","numbering_rule":"编号规则或没有提及","evidence":["对应章节、条款或页码"]}`) },
  {
    id: 'fixedBidDocumentFormat', label: '投标文件格式', required: true, output: 'json', description: '提取投标文件组成、章节顺序、附件模板、表格字段、占位符和填写说明。',
    prompt: () => `任务：从上传的招标文件、采购文件或询比文件中提取“固定投标文件格式/响应文件格式”。这项任务关注文件结构和模板内容，不是字体字号排版设置。

适用范围：固定格式可能出现在文件任意位置，包括“投标文件格式”“响应文件格式”“附件”“投标文件组成”“技术文件格式”“商务文件格式”“报价文件格式”“承诺函”“响应表”“偏离表”等章节，也可能分散在目录、正文和附件中。不要只查找某个固定章节名称。

请严格只提取原文明确出现的结构和字段，不要替投标人填写公司名称、报价、日期、资质或承诺内容。

必须输出合法 JSON，严格使用以下结构：
{
  "document_format_title": "原文中对固定投标文件格式的总称，没有提及则为空",
  "document_parts": [
    {
      "order": 1,
      "title": "文件部分或章节名称",
      "kind": "cover|qualification|business|technical|price|response_table|deviation_table|commitment|authorization|other",
      "required": "required|optional|conditional|unknown",
      "source": "章节、条款、页码或原文标题",
      "instructions": "该部分的填写、签字、盖章、装订、上传或提交说明",
      "fields": [
        {"name":"字段名称","type":"text|date|number|company|person|table|signature|stamp|unknown","required":"required|optional|conditional|unknown","placeholder":"原文中的横线/下划线/括号/空白提示，没有则为空","instruction":"字段填写说明"}
      ],
      "tables": [
        {"title":"表格名称","columns":["原文列名"],"row_requirement":"行数或填写要求，没有提及则为空","source":"表格所在章节或页码"}
      ],
      "nodes": [
        {"title":"????????????","kind":"fixed_form|fixed_table|response_table|generated_content|attachment|signature|other","instructions":"?????????","fields":[],"tables":[]}
      ]
    }
  ],
  "attachments": [
    {"order":1,"name":"附件名称","required":"required|optional|conditional|unknown","purpose":"用途","source":"章节、条款、页码或原文标题","fill_instructions":"填写说明","fields":["字段名称"]}
  ],
  "global_requirements": ["文件命名、份数、签字盖章、密封、上传格式等明确要求"],
  "unresolved_items": ["原文存在但无法完整结构化还原的图片表格、盖章位置或复杂附件"],
  "evidence": ["支持上述提取的原文标题、条款或页码"]
}

识别规则：
1. 按原文顺序保留 document_parts.order，不要把“格式要求”改写成系统默认的技术方案目录。
2. 看到空白线、下划线、括号、日期栏、签字栏、盖章栏时，作为 fields.placeholder 或 type=signature/stamp 保留。
3. 看到 Markdown/HTML 表格时，保留原文列名；无法可靠识别行内容时只提取 columns，不要编造行数据。
4. “必须提供”“应附”“须填写”通常标记 required；“如有”“如适用”标记 conditional；原文没有明确说明时标记 unknown。
5. 固定格式内容可能跨多个页面或章节，要合并同一附件/表格，但保留每个来源依据。
6. 没有发现固定格式时，返回空数组，并在 unresolved_items 中写“未发现明确固定投标文件格式”。
7. 只输出 JSON，不要输出 Markdown 代码块、解释或分析过程。
8. 不要输出工具调用、检索路径、/files/search、search_query、api_tool_source 或 <escape> 外壳。`,
  },
  { id: 'keyInfo', label: '投标关键节点', required: false, output: 'json', description: '公告、获取文件、递交、截止和开标信息。', prompt: () => jsonTask('提取投标关键节点', '提取招标公告发布日期、招标文件获取方式、售价、获取时间、提交地点、截止时间、开标时间、开标地点和其他注意事项。', `{"bid_announcement_time":"招标公告发布日期","bid_file_get_way":"招标文件获取方式","bid_file_price":"招标文件售价","get_bid_file_time":"获取招标文件时间","bid_document_submission_location":"投标文件提交地点","bid_submission_deadline":"投标截止时间","bid_opening_time":"开标时间","bid_opening_address":"开标地点","other_notes":"其他注意事项"}`) },
  { id: 'marginInfo', label: '投标保证金', required: false, output: 'json', description: '保证金金额、方式、截止和退还条件。', prompt: () => jsonTask('提取投标保证金信息', '提取投标保证金、缴纳方式、截止日期、退还条件、不予退还情形和其他注意事项。', `{"bidding_deposit":"投标保证金","payment_method":"缴纳方式","due_date":"截止日期","refund_conditions":"退还条件","non_refundable_conditions":"不予退还的情形","other_notes":"其他注意事项"}`) },
  { id: 'qualificationReview', label: '资格性审查', required: true, output: 'markdown', description: '投标人资格条件和资格审查要求。', prompt: () => '任务：提取招标文件中关于投标人资格性审查的信息。整理成方便阅读的 Markdown，不要使用表格；如果招标文件是表格，请转换为列表。仅输出整理结果。' },
  { id: 'complianceCheck', label: '符合性审查', required: true, output: 'markdown', description: '文件完整性、有效性、规范和偏差处理要求。', prompt: () => '任务：总结招标文件中关于符合性检查的信息，包括文件完整性、文件有效性、文件规范、偏差处理等。整理成 Markdown，不要使用表格。仅输出整理结果。' },
  { id: 'openBid', label: '开标要求', required: false, output: 'json', description: '开标时间地点、参与要求、无效标和流程。', prompt: () => jsonTask('提取开标信息', '提取时间地点、参与要求、无效标认定、异议处理、开标流程。', `{"time_place":"时间地点","part_req":"参与要求","invalid_bid":"无效标认定","objection":"异议处理","bid_process":"开标流程"}`) },
  { id: 'evaluationBid', label: '评标要求', required: false, output: 'json', description: '评标委员会、评分构成、方法和原则。', prompt: () => jsonTask('提取评标信息', '提取评标委员会组成、职责、评分构成、评标方法类型、评标原则和方法细节、其他评标相关说明。', `{"committee":"评标委员会组成","duties":"评标委员会职责","scoring":"评分构成","method":"评标方法类型","principles":"评标原则和方法细节","others":"其他和评标相关的说明"}`) },
  { id: 'businessScoring', label: '商务评分标准', required: true, output: 'markdown', description: '商务评分因素，为商务方案准备。', prompt: () => '任务：提取招标文件中的商务评分因素，为编写投标文件中的商务方案做准备。整理成 Markdown，不要使用表格。仅输出整理结果。' },
  { id: 'priceScoring', label: '价格评分标准', required: true, output: 'markdown', description: '提取价格分构成、权重分值、计算公式和评标基准价等价格评审规则。', prompt: () => '任务：提取招标文件中的价格评分标准，包括价格分构成、权重分值、计算公式、评标基准价、偏差计算方法及其他价格评审规则。整理成方便阅读的 Markdown，不要使用表格；如果招标文件是表格，请转换为列表。如果没有提及，写“没有提及”。仅输出整理结果。' },
  { id: 'technicalRequirements', label: '技术要求', required: true, output: 'markdown', description: '提取技术要求、技术参数、规格指标和响应要求，包含单独成册的技术要求文件。', prompt: () => '任务：提取招标文件中的技术要求，包括技术参数、规格指标、功能性能、接口标准、技术响应和偏离要求。若上下文包含多个来源文件，请把单独的技术要求、技术参数或规格文件与主招标文件中的技术要求一并整理，并注明来源文件名。整理成方便阅读的 Markdown，不要使用表格；如果招标文件是表格，请转换为列表。如果没有提及，写“没有提及”。仅输出整理结果。' },
  { id: 'discardedBids', label: '无效标与废标项', required: false, output: 'markdown', description: '投标无效、废标相关风险项。', prompt: buildInvalidBidAndRejectionItemsPrompt },
  { id: 'signingProcess', label: '合同授予与签订', required: false, output: 'json', description: '中标公示、合同签订、履约保证金和合同文本。', prompt: () => jsonTask('提取合同授予和签订流程', '提取中标公示、合同签订、履约保证金、合同文本等信息。', `{"bid_notice":"中标公示","contract_sign":"合同签订","performance_bond":"履约保证金","contract_text":"合同文本"}`) },
  { id: 'terminationCondition', label: '合同解除和终止', required: false, output: 'json', description: '违约解除、不可抗力、合同终止和争议解决。', prompt: () => jsonTask('提取合同解除和终止条件', '提取违约解除、不可抗力、合同终止、争议解决等信息。', `{"breach_termination":"违约解除","force_majeure":"不可抗力","contract_termination":"合同终止","dispute_resolution":"争议解决"}`) },
];


export function applyBuiltinProductPolicy(tasks: BidAnalysisTaskSpec[] = bidAnalysisTasks): BidAnalysisTaskSpec[] {
  return tasks.map((task) => {
    const next = applyBidAnalysisProductPolicy(task);
    return { ...task, label: next.label, required: next.required };
  });
}

export function getBidAnalysisTasks(mode: 'full' | 'key', tasks: BidAnalysisTaskSpec[] = bidAnalysisTasks): BidAnalysisTaskSpec[] {
  return mode === 'full' ? tasks : tasks.filter((task) => isBidAnalysisProductRequired(task.id, true));
}

export function getBidAnalysisTaskById(taskId: string, tasks: BidAnalysisTaskSpec[] = bidAnalysisTasks): BidAnalysisTaskSpec | undefined {
  return tasks.find((task) => task.id === taskId);
}

// 内置常量别名：提示词管理 store 的 seed 源 + DB 读失败兜底。
export const BUILTIN_BID_ANALYSIS_TASKS = bidAnalysisTasks;
export const BUILTIN_SYSTEM_PROMPT = stableSystemPrompt;

function normalizeBidAnalysisTaskIds(taskIds: unknown, tasks: BidAnalysisTaskSpec[] = bidAnalysisTasks): string[] {
  const catalogIds = tasks.map((task) => task.id);
  return expandBidAnalysisTaskIds(
    (Array.isArray(taskIds) ? taskIds : []).map((taskId) => String(taskId || '').trim()).filter(Boolean),
    catalogIds,
  );
}

// 对齐桌面 normalizeBidAnalysisConfig（cjs:166-181）：必填恒在；按 mode/选择决定 full/custom/key。
export function normalizeBidAnalysisConfig(mode: unknown, selectedTaskIds: unknown, tasks: BidAnalysisTaskSpec[] = bidAnalysisTasks): { mode: 'full' | 'custom' | 'key'; taskIds: string[] } {
  const requiredTaskIds = getBidAnalysisTasks('key', tasks).map((task) => task.id);
  const requiredSet = new Set(requiredTaskIds);
  const selectedSet = new Set([...requiredTaskIds, ...normalizeBidAnalysisTaskIds(selectedTaskIds, tasks)]);
  const selectedIds = tasks.filter((task) => selectedSet.has(task.id)).map((task) => task.id);
  const hasOptional = selectedIds.some((taskId) => !requiredSet.has(taskId));
  const hasAll = selectedIds.length === tasks.length;

  if (mode === 'full' || hasAll) {
    return { mode: 'full', taskIds: tasks.map((task) => task.id) };
  }
  if (mode === 'custom' || hasOptional) {
    return { mode: 'custom', taskIds: selectedIds };
  }
  return { mode: 'key', taskIds: requiredTaskIds };
}

// 多标段上下文提示（移植自 client/electron/utils/bidSectionContext.cjs）。
function normalizeContextText(value: unknown): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}
function normalizeContextEvidence(value: unknown): string[] {
  return (Array.isArray(value) ? value : [])
    .map(normalizeContextText)
    .filter(Boolean)
    .slice(0, 6);
}
export function buildBidSectionContextHint(
  selectedSection: { title?: unknown; headLine?: unknown; head_line?: unknown; description?: unknown; evidence?: unknown } | null,
  options: { hasSelectedSection?: boolean } = {},
): string {
  const hasSelectedSection = options.hasSelectedSection === true;
  const title = normalizeContextText(selectedSection?.title);
  const headLine = normalizeContextText(selectedSection?.headLine || selectedSection?.head_line);
  const description = normalizeContextText(selectedSection?.description);
  const evidence = normalizeContextEvidence(selectedSection?.evidence);

  if (!title && !headLine && !description && !evidence.length) {
    return hasSelectedSection
      ? '本项目为多标段，当前招标文件已按用户选择的投标范围处理。请以当前输入内容为准，不要主动扩展到其他标段。'
      : '';
  }

  const lines = [
    '本项目为多标段，当前招标文件已按用户选择的投标范围处理。请仅关注当前选择标段和当前输入内容，不要主动扩展到其他标段。',
  ];
  if (title) lines.push(`当前选择标段：${title}`);
  if (headLine) lines.push(`AI 识别标题行：${headLine}`);
  if (description) lines.push(`AI 识别描述：${description}`);
  if (evidence.length) lines.push(`AI 识别依据：${evidence.join('；')}`);
  return lines.join('\n');
}

export function assembleBidAnalysisSystemContent(
  systemPrompt: string = stableSystemPrompt,
  sectionHint?: string,
  structuredContext?: string,
): string {
  return [systemPrompt, String(sectionHint || '').trim(), String(structuredContext || '').trim()].filter(Boolean).join('\n\n');
}

export function buildTenderContextMessages(fileContent: string, sectionHint?: string, systemPrompt: string = stableSystemPrompt, structuredContext?: string): Array<{ role: string; content: string }> {
  // Some text models reject any system message after the first one with
  // "System message must be at the beginning." Keep a single leading system turn.
  return [
    { role: 'system', content: assembleBidAnalysisSystemContent(systemPrompt, sectionHint, structuredContext) },
    { role: 'user', content: `以下是完整招标文件。后续任务需要基于这份招标文件完成；如后续消息提供补充上下文，请按具体任务要求综合使用：\n\n${fileContent}` },
  ];
}

function buildMessages(fileContent: string, task: BidAnalysisTaskSpec, sectionHint?: string, systemPrompt?: string, structuredContext?: string): Array<{ role: string; content: string }> {
  const messages = buildTenderContextMessages(fileContent, sectionHint, systemPrompt, structuredContext);
  messages.push({ role: 'user', content: task.prompt() });
  return messages;
}

async function runSingleBidAnalysisPromptTask({
  aiService,
  fileContent,
  task,
  sectionHint,
  systemPrompt,
  structuredContext,
  logTitle,
}: {
  aiService: DesktopAiService;
  fileContent: string;
  task: BidAnalysisTaskSpec;
  sectionHint?: string;
  systemPrompt?: string;
  structuredContext?: string;
  logTitle?: string;
}): Promise<string> {
  const messages = buildMessages(fileContent, task, sectionHint, systemPrompt, structuredContext);
  return requestBidAnalysisChat(aiService, messages, task, logTitle || `招标解析-${task.label}`);
}

export const TOOL_CALL_RETRY_INSTRUCTION = '上一次输出不是最终结果，而是工具调用、检索路径或其它外壳。不要输出 path、/files/search、search_query、api_tool_source、<escape> 或任何工具调用。只根据已提供的上下文输出任务要求的最终结果。';

export async function requestBidAnalysisChat(
  aiService: DesktopAiService,
  messages: Array<{ role: string; content: string }>,
  task: Pick<BidAnalysisTaskSpec, 'output' | 'label'>,
  logTitle: string,
): Promise<string> {
  const request: Record<string, unknown> = {
    messages,
    temperature: 0.1,
    response_format: task.output === 'json' ? { type: 'json_object' } : undefined,
    logTitle,
  };
  const content = String(await aiService.chat(request) || '');
  if (!isToolCallShapedBidAnalysisContent(content)) return content;
  return String(await aiService.chat({
    ...request,
    logTitle: `${logTitle}-纠偏`,
    messages: [
      ...messages,
      { role: 'assistant', content },
      { role: 'user', content: TOOL_CALL_RETRY_INSTRUCTION },
    ],
  }) || content);
}

// 对齐桌面 runBidAnalysisPromptTask（bidAnalysisTask.cjs:215-245）。
// segments 未提供时按 config 的 context_length_limit 切；≤1 段直出，>1 段并发 + 合并。
export async function runBidAnalysisPromptTask({
  aiService,
  fileContent,
  fileSegments,
  task,
  sectionHint,
  systemPrompt,
  structuredContext,
}: {
  aiService: DesktopAiService;
  fileContent: string;
  fileSegments?: string[];
  task: BidAnalysisTaskSpec;
  sectionHint?: string;
  systemPrompt?: string;
  structuredContext?: string;
}): Promise<string> {
  const effectiveSystemPrompt = systemPrompt || stableSystemPrompt;
  const segments = Array.isArray(fileSegments) && fileSegments.length
    ? fileSegments
    : splitUserTextByContextLimit(fileContent, typeof aiService.getConfig === 'function' ? aiService.getConfig() : {});
  if (segments.length <= 1) {
    return runSingleBidAnalysisPromptTask({ aiService, fileContent: segments[0] || fileContent, task, sectionHint, systemPrompt: effectiveSystemPrompt, structuredContext });
  }

  const segmentResults = await Promise.all(segments.map(async (segmentContent, index) => ({
    segmentIndex: index + 1,
    totalSegments: segments.length,
    content: await runSingleBidAnalysisPromptTask({
      aiService,
      fileContent: segmentContent,
      task,
      sectionHint,
      systemPrompt: effectiveSystemPrompt,
      structuredContext,
      logTitle: `招标解析-${task.label}-第${index + 1}段`,
    }),
  })));

  const merged = await mergeSegmentedAiResults({
    aiService,
    segmentResults,
    taskPrompt: task.prompt(),
    output: task.output,
    systemPrompt: effectiveSystemPrompt,
    sectionHint,
    taskLabel: task.label,
    logTitle: `招标解析合并-${task.label}`,
  });
  if (!isToolCallShapedBidAnalysisContent(merged)) return merged;
  return requestBidAnalysisChat(
    aiService,
    [
      { role: 'system', content: effectiveSystemPrompt },
      ...(sectionHint ? [{ role: 'system', content: sectionHint }] : []),
      { role: 'user', content: `先前合并结果无效（疑似工具调用泄漏）。请按原始任务要求重新输出最终结果，不要输出工具调用或检索路径。\n\n原始任务要求：\n${task.prompt()}` },
    ],
    task,
    `招标解析合并纠偏-${task.label}`,
  );
}

// rejection-items-extraction runner 的默认 prompt：从 buildInvalidBidAndRejectionItemsPrompt 产出
// 4 段 Markdown。runner 经 loadRejectionInvalidBidPrompt 取 DB 可编辑版本（兜底走此函数）。
// 保留导出供 prompts/store.ts seed 与兜底使用。
export { buildInvalidBidAndRejectionItemsPrompt as buildRejectionInvalidBidPromptDefault };
