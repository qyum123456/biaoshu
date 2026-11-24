/**
 * Drop invented example identities from generated bid text when they are not
 * supported by retrieved evidence. Classic textbook names, template phones
 * and placeholder emails become 待补充 instead of being left as fake facts.
 */

const EXAMPLE_NAMES = ['张三', '李四', '王五', '赵六', '王小明', '某某某', '某某人'];
const EXAMPLE_PHONE = /(?<![A-Za-z0-9])(?:1[3-9]\d[Xx*]{4,8}\d{0,4}|400[- ]?[Xx*]{3}[- ]?[Xx*]{4}|1[3-9]\d(?:[- ]?\d{4}){2}(?=.*[Xx*])|\d{3,4}-[Xx*]{3,4}-[Xx*]{3,4})(?![A-Za-z0-9])/g;
const EXAMPLE_EMAIL = /(?:[A-Za-z0-9._%+-]+@(?:example\.com|test\.com|email\.com|xxx\.com|yourcompany\.com)|[A-Za-z0-9._%+-]*\b(?:service|admin|contact|support)@[A-Za-z0-9.-]*xxx[A-Za-z0-9.-]*\.[A-Za-z]{2,})/gi;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function evidenceHas(evidence: string, token: string): boolean {
  if (!token) return false;
  return String(evidence || '').includes(token);
}

function replaceIfUngrounded(content: string, evidence: string, pattern: RegExp, fallback: string): string {
  return content.replace(pattern, (match) => (evidenceHas(evidence, match) ? match : fallback));
}

export function sanitizeUngroundedExampleIdentities(content: string, evidenceText = ''): string {
  let text = String(content || '');
  if (!text) return text;
  const evidence = String(evidenceText || '');

  for (const name of EXAMPLE_NAMES) {
    if (evidenceHas(evidence, name)) continue;
    text = text.replace(new RegExp(escapeRegExp(name), 'g'), '待补充');
  }

  text = replaceIfUngrounded(text, evidence, EXAMPLE_PHONE, '待补充');
  text = replaceIfUngrounded(text, evidence, EXAMPLE_EMAIL, '待补充');
  return text;
}
