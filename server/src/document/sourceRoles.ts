export type SourceRole = 'project_identity' | 'technical_requirement' | 'business_requirement' | 'commercial_requirement' | 'evaluation_rule' | 'delivery_acceptance' | 'contractual_term' | 'response_format_instruction' | 'fixed_output_template' | 'unknown';

export function classifySourceRole(headingPath: string[], text: string): SourceRole {
  const value = `${headingPath.join(' ')} ${text}`.replace(/\s+/g, '');
  if (/(投标文件格式|响应文件格式|编制说明|组成及格式|附件格式|填写格式)/u.test(value)) return 'fixed_output_template';
  if (/(技术要求|技术参数|规格要求|技术指标|技术响应)/u.test(value)) return 'technical_requirement';
  if (/(评分标准|评标标准|评分办法|商务评分|技术评分)/u.test(value)) return 'evaluation_rule';
  if (/(交货|交付|验收|质保|售后|服务期限|完成时限)/u.test(value)) return 'delivery_acceptance';
  if (/(合同|违约|付款|结算|解除|终止)/u.test(value)) return 'contractual_term';
  if (/(报价|最高限价|价格|金额|商务要求)/u.test(value)) return 'commercial_requirement';
  if (/(资格|资质|业绩|投标人)/u.test(value)) return 'business_requirement';
  if (/(项目名称|项目编号|采购内容|招标内容)/u.test(value)) return 'project_identity';
  if (/(投标文件|响应文件|签字|盖章|装订|递交)/u.test(value)) return 'response_format_instruction';
  return 'unknown';
}
