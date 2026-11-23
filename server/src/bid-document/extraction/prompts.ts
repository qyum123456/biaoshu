import type { TenderMarkdownSource } from './types';

export function buildCompositionPrompt(args: {
  source: TenderMarkdownSource;
  chunk: string;
  chunkIndex: number;
  chunkCount: number;
  priorFixedFormat?: string;
  priorResponseRequirements?: string;
}): Array<{ role: 'system' | 'user'; content: string }> {
  return [
    {
      role: 'system',
      content: [
        '你是招标文件结构提取器。只识别输入招标文件 Markdown 中有依据的投标文件组成、独立递交文件、章节和附件。',
        '不得按常见投标习惯补出投标函、授权书、商务标、技术标、报价文件或任何其他项目。没有明文依据就留空并标记 unknown/unresolved。',
        '区分原文明确要求与推断。投标文件评分或建议目录不得误判为强制提交结构。若出现互相矛盾的要求，将两段原文放入 conflicts，不要自行裁决。',
        '每条证据必须逐字摘录输入中的短原文，sourceId 必须使用给定 sourceId。禁止输出页码、bbox、置信度数值、企业信息、人员信息、资质事实或报价。',
        '不要把招标方提供的表格列标题扩展成不存在的行、字段、合并单元格或签章位置。',
        '只输出符合 JSON Schema 的 JSON，不要 Markdown 或解释。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: JSON.stringify({
        stage: 'composition',
        source: { sourceId: args.source.sourceId, fileName: args.source.fileName, parserLabel: args.source.parserLabel || 'unknown' },
        chunk: { index: args.chunkIndex, count: args.chunkCount, markdown: args.chunk },
        reusedBidAnalysisContext: {
          fixedBidDocumentFormat: args.priorFixedFormat || 'not available',
          responseFileRequirements: args.priorResponseRequirements || 'not available',
          note: '这些是既有 bid-analysis 结果，只作导航线索；与原文冲突时以本次输入原文为准。',
        },
        outputContract: {
          outputMode: 'single_document|multiple_documents|tender_defined|unknown',
          outputs: [{ order: 0, label: '原文明确的递交文件或分册名称', fileNamePattern: '仅原文明确要求时填写', requiredness: 'required|optional|conditional|unknown', splitRequirement: 'separate|combined|unknown', formats: ['docx|pdf|zip|source_docx|unknown'], partTitles: ['对应部分标题'], evidence: [{ sourceId: args.source.sourceId, quote: '原文逐字短引文', certainty: 'explicit|inferred|unknown' }] }],
          parts: [{ title: '原文明确的文件部分名称', kind: 'business|technical|price|qualification|appendix|custom|unknown', requiredness: 'required|optional|conditional|unknown', order: 0, instructions: '只提取原文中的提交说明', evidence: [], nodes: [] }],
          conflicts: [{ topic: '冲突主题', statements: [{ sourceId: args.source.sourceId, quote: '冲突原文', certainty: 'explicit' }] }],
          unresolvedItems: [{ message: '无法确定的拆分/组成问题', severity: 'error|warning', evidence: { sourceId: args.source.sourceId, quote: '有关原文', certainty: 'unknown' } }],
        },
        extractionRules: [
          '只输出本段能证实的结构。某个主题/部分没有出现在本段时不要推断；跨段合并由程序处理。',
          'order 按原文出现次序从 0 开始。requiredness 为原文没有说清时必须 unknown。',
          '没有明确输出拆分方式时 outputMode=unknown、outputs=[]；不得默认单文件或商务/技术分册。',
          '如果本段没有结构证据，parts 和 outputs 返回空数组；必要时写入 unresolvedItems。',
          '本阶段只识别顶层部分和输出策略，parts[*].nodes 必须返回空数组。',
          '响应格式、签章和附件的具体文字要保留原文证据。',
        ],
      }),
    },
  ];
}

export function buildNodeDetailPrompt(args: {
  source: TenderMarkdownSource;
  chunk: string;
  chunkIndex: number;
  chunkCount: number;
  candidates: Array<{ title: string; kind: string; requiredness: string; order: number }>;
  priorFixedFormat?: string;
}): Array<{ role: 'system' | 'user'; content: string }> {
  return [
    {
      role: 'system',
      content: [
        '你是投标文件章节细化器。只为候选顶层部分识别本段中明文要求的具体表单、表格、附件、响应表和生成内容节点。',
        '候选顶层部分是先前识别结果，不代表其中的常见节点必然存在。只输出当前原文能证实的节点；没有依据不得补齐。',
        '每个节点、字段和表格提示都必须有可逐字验证的原文 quote 和给定 sourceId；不确定字段标 unknown。不要编造表格行列、合并关系、页码、bbox、企业资料或报价。',
        'fixed_table 只表示原文提到一个固定表格；columns 仅列明原文可见的列标题，不得推演物理表格布局。',
        '只输出符合 JSON Schema 的 JSON，不要 Markdown 或解释。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: JSON.stringify({
        stage: 'node_details',
        source: { sourceId: args.source.sourceId, fileName: args.source.fileName },
        chunk: { index: args.chunkIndex, count: args.chunkCount, markdown: args.chunk },
        confirmedCandidates: args.candidates,
        reusedBidAnalysisContext: args.priorFixedFormat || 'not available',
        outputContract: {
          outputMode: 'unknown', outputs: [], conflicts: [], unresolvedItems: [],
          parts: [{ title: '必须与某一个候选 title 完全一致', kind: '候选 kind', requiredness: 'required|optional|conditional|unknown', order: 0, instructions: '原文填写说明', evidence: [], nodes: [{ title: '原文中的节点名', kind: 'cover|toc|fixed_form|fixed_table|attachment|generated_content|response_table|composite|unknown', requiredness: 'required|optional|conditional|unknown', order: 0, instructions: '原文说明', evidence: [{ sourceId: args.source.sourceId, quote: '原文逐字短引文', certainty: 'explicit|inferred|unknown' }], fields: [{ name: '原文表单字段名', dataType: 'string|number|date|company|person|signature|seal|unknown', requiredness: 'required|optional|conditional|unknown', instruction: '原文填写说明', evidence: [] }], tables: [{ title: '原文表格名', columns: ['仅原文明示的列名'], rowRequirement: '原文对行数/填写范围的说明', requiredness: 'required|optional|conditional|unknown', evidence: [] }], children: [] }] }],
        },
        extractionRules: [
          '只允许输出 confirmedCandidates 中的部分；没有任何节点时 parts 返回空数组。',
          'fixed_form 用于有原文固定表单/格式；fixed_table 用于有原文固定表格；attachment 用于独立证明材料或附件要求；response_table 用于偏离/响应表；generated_content 只用于招标文件明确要求编写的方案章节。',
          '不因“资格审查”一词就推断必须存在某种证书；不把评分点自动变成强制提交附件。',
          '节点 order 按原文顺序从 0 开始。每个字段/table hint 都必须提供能支持它的原文证据。',
          '即使没有内容，顶层 outputMode/outputs/conflicts/unresolvedItems、part.instructions/evidence/nodes、node.evidence/fields/tables/children、field.evidence、table.columns/evidence 也必须输出；空集合用 []，空说明用 ""。',
          '每条 quote 至少包含 4 个原文字符。若无法给出这么长的原文引用，不要输出该证据，改写 unresolvedItems 说明无法定位。',
          'node.kind 只能使用 cover、toc、fixed_form、fixed_table、attachment、generated_content、response_table、composite、unknown。不要输出任何其他分类名称。',
          '不要在 details 阶段新增输出文件策略或顶层部分。',
        ],
      }),
    },
  ];
}
