// 招标解析结果内容规范化与结构校验：剥 <escape>、拒收工具调用泄漏、JSON 形态检查。
// 前后端共用，避免只修展示层或只修落库一侧。

export const BID_ANALYSIS_JSON_TASK_IDS = Object.freeze([
  'projectInfo',
  'partAInfo',
  'deliveryAndServiceRequirements',
  'responseFormatRules',
  'fixedBidDocumentFormat',
  'agentInfo',
  'keyInfo',
  'marginInfo',
  'openBid',
  'evaluationBid',
  'signingProcess',
  'terminationCondition',
]);

export function unwrapBidAnalysisContent(content) {
  let text = String(content || '').replace(/^\uFEFF/, '').trim();
  for (let i = 0; i < 4; i += 1) {
    const tagged = text.match(/^<escape>\s*([\s\S]*?)\s*<\/escape>$/i);
    if (tagged) {
      text = String(tagged[1] || '').trim();
      continue;
    }
    const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fenced) {
      text = String(fenced[1] || '').trim();
      continue;
    }
    break;
  }
  return text;
}

function looksLikeToolCallText(text) {
  const sample = String(text || '').slice(0, 4000);
  if (!sample) return false;
  if (/["']path["']\s*:\s*["'][^"']*files\/search/i.test(sample)) return true;
  if (/["']api_tool_source["']\s*:/i.test(sample)) return true;
  if (/["']search_query["']\s*:/i.test(sample) && /["']args["']\s*:/i.test(sample)) return true;
  if (/["']tool_calls["']\s*:/i.test(sample) && /["']function["']\s*:/i.test(sample)) return true;
  return false;
}

export function isToolCallShapedBidAnalysisContent(content) {
  const text = unwrapBidAnalysisContent(content);
  if (!text) return false;
  if (looksLikeToolCallText(text)) return true;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const path = String(parsed.path || '');
    if (path.includes('files/search') || path === '/files/search') return true;
    if (parsed.api_tool_source) return true;
    if (parsed.args && typeof parsed.args === 'object' && (parsed.args.search_query || parsed.args.query)) return true;
    if (Array.isArray(parsed.tool_calls) && parsed.tool_calls.length) return true;
    return false;
  } catch {
    // 可能是两个 JSON 对象粘连（工具调用 + 工具结果），parse 失败仍按文本特征判定。
    return looksLikeToolCallText(text);
  }
}

export function parseBidAnalysisJsonObject(content) {
  const text = unwrapBidAnalysisContent(content);
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isBidAnalysisJsonTaskId(taskId) {
  return BID_ANALYSIS_JSON_TASK_IDS.includes(String(taskId || ''));
}

export function validateBidAnalysisStoredContent(taskId, content, output) {
  const text = String(content || '').trim();
  if (!text) {
    return { ok: false, reason: '解析结果为空', normalizedContent: '' };
  }
  const normalizedContent = unwrapBidAnalysisContent(text);
  if (!normalizedContent) {
    return { ok: false, reason: '解析结果为空', normalizedContent: '' };
  }
  if (isToolCallShapedBidAnalysisContent(normalizedContent)) {
    return {
      ok: false,
      reason: '解析结果疑似工具调用泄漏，不是有效的结构化抽取结果',
      normalizedContent,
    };
  }

  const wantsJson = output === 'json' || isBidAnalysisJsonTaskId(taskId);
  if (!wantsJson) {
    return { ok: true, reason: '', normalizedContent };
  }

  const parsed = parseBidAnalysisJsonObject(normalizedContent);
  if (!parsed) {
    return {
      ok: false,
      reason: 'JSON 解析失败：结果不是合法 JSON 对象（可能仍带有 escape 包裹或工具调用残留）',
      normalizedContent,
    };
  }

  if (String(taskId || '') === 'fixedBidDocumentFormat') {
    if (!Array.isArray(parsed.document_parts)) {
      return {
        ok: false,
        reason: '投标文件格式结果缺少 document_parts，不是可用的格式树',
        normalizedContent: JSON.stringify(parsed),
      };
    }
  }

  return {
    ok: true,
    reason: '',
    // 落库时统一存去壳后的 JSON 文本，便于前后端直接 parse。
    normalizedContent: JSON.stringify(parsed),
  };
}

export function hasValidBidAnalysisTaskContent(item, taskId, output) {
  if (!item || item.status !== 'success') return false;
  const result = validateBidAnalysisStoredContent(taskId, item.content, output);
  return result.ok;
}
