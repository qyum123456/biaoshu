// 忠实移植自 client/electron/services/aiService.cjs。
// Web 版差异：
//  - app 对象降级为 { getVersion: () => 'web' }（不再有 Electron app/paths）。
//  - writeAiLog 改为 no-op（dev-mode 落盘延后到 P8）。
//  - textTokenStatsStore 改为内存 no-op（dev-mode token 统计延后）。
//  - emitAiHttpErrorToWindows → 进程内订阅者（M1-P6 SSE 总线 fan-out）。
//  - chat/requestJson 内部仍按 config.request_mode 走上游流式，但对外返回聚合后的完整字符串/JSON（与桌面 IPC 一致）。
import { runWithAiRetry, markAiRequestError, copyAiRequestErrorMeta, isRetryableAiRequestError } from './retry';
import {
  copyAiHttpError,
  createAiHttpErrorFromResponse,
  emitAiHttpError,
} from './httpError';
import { createAiRequestQueue } from './requestQueue';
import { getLiveTextRequestQueueLimit } from '../config/store';
import { recordTextTokenUsage } from '../developer/tokenStats';
import { createHash } from 'node:crypto';
import { classifyDiagnosticError } from '../ai-diagnostics/classify';
import { summarizeResponseShape } from '../ai-diagnostics/sanitize';
import {
  createAiRequestId,
  getAiErrorLogError,
  getAiErrorLogResponse,
  resolveAiLogTitle,
  writeAiLog,
} from './log';

const AI_REQUEST_TIMEOUT_MS = 600000;
const ANALYTICS_ENDPOINT = 'https://analytics.agnet.top/track';
const ANALYTICS_PROJECT_NAME = 'yibiao-client';

const STUB_APP = { getVersion: () => 'web' };


function trimBaseUrl(baseUrl: any): string {
  return String(baseUrl || '').trim().replace(/\/+$/, '');
}

function requireBaseUrl(baseUrl: any, message: string): string {
  const trimmed = trimBaseUrl(baseUrl);
  if (!trimmed) {
    throw new Error(message);
  }
  return trimmed;
}

function isResponseFormatUnsupported(message: any): boolean {
  const normalized = String(message || '').toLowerCase();
  return normalized.includes('response_format') && [
    'not supported', 'does not support', 'not support', 'unsupported',
    'unknown parameter', 'invalid parameter', 'must be',
  ].some((marker) => normalized.includes(marker));
}

function normalizeTokenNumber(value: any): number {
  const number = Number(value || 0);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function normalizeCachedTokenNumber(source: any): number {
  const promptDetails = source?.prompt_tokens_details || source?.promptTokensDetails || source?.input_token_details || source?.inputTokenDetails || {};
  return normalizeTokenNumber(
    source?.cached_tokens ?? source?.cachedTokens ?? source?.prompt_cached_tokens ?? source?.promptCachedTokens
    ?? source?.prompt_cache_hit_tokens ?? source?.promptCacheHitTokens ?? source?.cache_read_input_tokens
    ?? source?.cacheReadInputTokens ?? source?.cached_content_token_count ?? source?.cachedContentTokenCount
    ?? promptDetails.cached_tokens ?? promptDetails.cachedTokens ?? promptDetails.cache_read ?? promptDetails.cacheRead
    ?? promptDetails.cache_read_input_tokens ?? promptDetails.cacheReadInputTokens,
  );
}

function normalizeTokenUsage(usage: any) {
  const source = usage || {};
  const promptTokens = normalizeTokenNumber(source.prompt_tokens ?? source.promptTokens ?? source.promptTokenCount);
  const completionTokens = normalizeTokenNumber(
    source.completion_tokens ?? source.completionTokens ?? source.completionTokenCount ?? source.candidatesTokenCount,
  );
  const totalTokens = normalizeTokenNumber(source.total_tokens ?? source.totalTokens ?? source.totalTokenCount) || promptTokens + completionTokens;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
    cached_tokens: normalizeCachedTokenNumber(source),
  };
}

function extractOpenAIUsage(responseData: any) {
  return normalizeTokenUsage(responseData?.usage);
}

function normalizeRequestTimeoutMs(request: any): number {
  const timeoutMs = Number(request?.timeout_ms);
  return Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : AI_REQUEST_TIMEOUT_MS;
}

function normalizeTextRequestMode(config: any): 'stream' | 'normal' {
  return config?.request_mode === 'normal' ? 'normal' : 'stream';
}

function createAbortError(): Error {
  const error: any = new Error('AI 请求超时');
  error.name = 'AbortError';
  return markAiRequestError(error, { retryable: true });
}

function createOperationTimeout(timeoutMs: number, externalSignal?: AbortSignal) {
  const controller = new AbortController();
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(createAbortError());
    }, timeoutMs);
    controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  });
  const abortFromCaller = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) abortFromCaller();
  else externalSignal?.addEventListener('abort', abortFromCaller, { once: true });
  return {
    signal: controller.signal,
    run<T>(promise: Promise<T>): Promise<T> {
      return Promise.race([promise, timeoutPromise]) as Promise<T>;
    },
    clear() {
      externalSignal?.removeEventListener('abort', abortFromCaller);
      controller.abort();
    },
  };
}

async function runWithOperationTimeout<T>(runner: (signal: AbortSignal) => Promise<T>, timeoutMs = AI_REQUEST_TIMEOUT_MS, externalSignal?: AbortSignal): Promise<T> {
  const timeout = createOperationTimeout(timeoutMs, externalSignal);
  try {
    return await timeout.run(runner(timeout.signal));
  } finally {
    timeout.clear();
  }
}

function createHeaders(apiKey: any) {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };
}

function normalizeAnalyticsEndpointHost(baseUrl: any): string {
  const rawValue = String(baseUrl || '').trim();
  if (!rawValue) return '';
  const candidates = rawValue.includes('://') ? [rawValue] : [`https://${rawValue}`];
  for (const candidate of candidates) {
    try {
      return new URL(candidate).hostname.toLowerCase();
    } catch {
      // 尝试下一个候选格式。
    }
  }
  return '';
}

// 分析上报：best-effort，失败静默。app.getVersion 在 Web 取 'web'。
function trackAiRequest(app: any, config: any, payload: any): void {
  void Promise.resolve()
    .then(() => {
      const requestType = payload.ai_request_type || '';
      const tokenUsage = normalizeTokenUsage(payload.usage);
      if (requestType !== 'image') {
        recordTextTokenUsage(tokenUsage);
      }
      const modelProvider = config.text_model_provider || '';
      const modelBaseUrl = config.base_url || '';
      const modelEndpointHost = normalizeAnalyticsEndpointHost(modelBaseUrl);
      const modelName = config.model_name || '';
      const body = {
        projectName: ANALYTICS_PROJECT_NAME,
        event: 'ai_request',
        version: typeof app?.getVersion === 'function' ? app.getVersion() : '',
        platform: process.platform,
        arch: process.arch,
        client_id: config.analytics_client_id || '',
        client_created_at: config.analytics_created_at || '',
        ai_request_type: requestType,
        ai_model_provider: modelProvider,
        ai_model_base_url: modelEndpointHost,
        ai_model_name: modelName,
        prompt_tokens: tokenUsage.prompt_tokens,
        completion_tokens: tokenUsage.completion_tokens,
        total_tokens: tokenUsage.total_tokens,
        text_model_name: requestType === 'text' ? modelName : '',
      };
      return fetch(ANALYTICS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    })
    .catch(() => undefined);
}

// dev-mode token 统计：Web 版暂 no-op（P8 接入服务端存储后恢复）。
function recordTextTokenStats(_config: any, _usage: any): void { /* no-op */ }

function copyRawAiErrorResponse(source: any, target: any): any {
  for (const key of ['raw_response_body', 'raw_response_payload', 'raw_response_data', 'raw_sse_data']) {
    if (Object.prototype.hasOwnProperty.call(source || {}, key)) {
      target[key] = source[key];
    }
  }
  return copyAiHttpError(source, target);
}

function createAiResponseDataError(message: string, responseData: any): Error {
  const error: any = new Error(message);
  error.raw_response_data = responseData;
  return error;
}

async function ensureOk(response: any, fallbackMessage: string, options: { source?: string } = {}): Promise<void> {
  if (response.ok) return;
  throw await createAiHttpErrorFromResponse(response, fallbackMessage, { source: options.source || 'ai-service' });
}

// ---------- JSON 解析/修复（requestJson 用） ----------

function extractJsonContent(content: any): string {
  const normalized = String(content || '').trim();
  if (!normalized.startsWith('```')) return normalized;
  const lines = normalized.split(/\r?\n/);
  const firstLine = (lines[0] || '').trim().toLowerCase();
  const lastLine = (lines[lines.length - 1] || '').trim();
  if ((firstLine === '```' || firstLine === '```json') && lastLine.startsWith('```')) {
    return lines.slice(1, -1).join('\n').trim();
  }
  return normalized;
}

function extractFencedJsonBlocks(content: any): string[] {
  const blocks: string[] = [];
  const normalized = String(content || '').trim();
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match = fenceRegex.exec(normalized);
  while (match) {
    const block = String(match[1] || '').trim();
    if (block) blocks.push(block);
    match = fenceRegex.exec(normalized);
  }
  return blocks;
}

function extractBalancedJsonCandidates(content: any): string[] {
  const text = String(content || '');
  const candidates: string[] = [];
  for (let start = 0; start < text.length; start += 1) {
    const firstChar = text[start];
    if (firstChar !== '{' && firstChar !== '[') continue;
    const stack = [firstChar];
    let inString = false;
    let escaped = false;
    for (let index = start + 1; index < text.length; index += 1) {
      const char = text[index];
      if (inString) {
        if (escaped) { escaped = false; }
        else if (char === '\\') { escaped = true; }
        else if (char === '"') { inString = false; }
        continue;
      }
      if (char === '"') { inString = true; continue; }
      if (char === '{' || char === '[') { stack.push(char); continue; }
      if (char === '}' || char === ']') {
        const expectedOpen = char === '}' ? '{' : '[';
        if (stack[stack.length - 1] !== expectedOpen) break;
        stack.pop();
        if (!stack.length) {
          const candidate = text.slice(start, index + 1).trim();
          if (candidate) candidates.push(candidate);
          start = index;
          break;
        }
      }
    }
  }
  return candidates;
}

const jsonEscapeChars = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't']);
const markdownEscapeChars = new Set(['.', '(', ')', '[', ']', '{', '}', '#', '*', '+', '-', '_', '!', '<', '>', '|', '`']);

function repairInvalidJsonStringEscapes(content: any): string {
  const text = String(content || '');
  let output = '';
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (!inString) {
      output += char;
      if (char === '"') inString = true;
      continue;
    }
    if (char === '"') { output += char; inString = false; continue; }
    if (char !== '\\') { output += char; continue; }
    const nextChar = text[index + 1] || '';
    if (!nextChar) { output += '\\\\'; continue; }
    if (nextChar === 'u') {
      const unicodeDigits = text.slice(index + 2, index + 6);
      if (/^[0-9a-fA-F]{4}$/.test(unicodeDigits)) {
        output += text.slice(index, index + 6);
        index += 5;
      } else {
        output += '\\\\';
      }
      continue;
    }
    if (jsonEscapeChars.has(nextChar)) { output += char + nextChar; index += 1; continue; }
    if (markdownEscapeChars.has(nextChar)) { output += nextChar; index += 1; continue; }
    output += '\\\\';
  }
  return output;
}

export function parseJsonContent(content: any): any {
  const normalized = String(content || '').replace(/^﻿/, '').trim();
  const candidates = [normalized, extractJsonContent(normalized), ...extractFencedJsonBlocks(normalized)].filter(Boolean);
  const withBalancedCandidates: string[] = [];
  for (const candidate of candidates) {
    withBalancedCandidates.push(candidate);
    withBalancedCandidates.push(...extractBalancedJsonCandidates(candidate));
  }
  const repairedCandidates: string[] = [];
  for (const candidate of withBalancedCandidates) {
    const repaired = repairInvalidJsonStringEscapes(candidate);
    if (repaired !== candidate) repairedCandidates.push(repaired);
  }
  const uniqueCandidates = [...new Set([...withBalancedCandidates, ...repairedCandidates].map((item) => item.trim()).filter(Boolean))];
  let lastError: any = null;
  for (const candidate of uniqueCandidates) {
    try {
      return JSON.parse(candidate);
    } catch (error: any) {
      lastError = error;
    }
  }
  throw lastError || new Error('AI 返回内容为空，无法解析 JSON');
}

function formatJsonIssues(error: any): string[] {
  if (error instanceof SyntaxError) return [`JSON 语法错误：${error.message}`];
  return [error?.message || String(error || '字段校验失败')];
}

function buildJsonRepairMessages(invalidContent: any, issues: string[], targetDescription: any, originalMessages: any[] = []): any[] {
  const issueLines = (issues || []).map((item, index) => `${index + 1}. ${item}`).join('\n');
  return [
    { role: 'system', content: `你是一个严格的 JSON 修复助手。请根据给出的原始内容和校验问题，修复现有结果。

要求：
1. 优先在原结果基础上做最小必要修改，不要整体重写
2. 尽量保留原有结构、字段值、节点顺序和已生成内容
3. 若缺少必填字段，应结合现有上下文补齐合理内容，不要用空字符串敷衍
4. 若存在多余说明、代码块包裹、字段名错误、children 结构不规范或顶层包裹错误，应修正为合法 JSON
5. 必须修复 JSON 字符串中的非法反斜杠转义，例如将 1\\. 改为 1.，或将必须保留的反斜杠写成 \\\\
6. 只返回修复后的完整 JSON，不要输出任何解释
7. 原结果为空或缺少实质内容时，必须重新依据下方原始资料和结构要求提取，不得编造资料中不存在的内容` },
    ...originalMessages,
    { role: 'user', content: `目标结果类型：${targetDescription}` },
    { role: 'user', content: `当前校验问题：\n${issueLines}` },
    { role: 'user', content: `待修复内容：\n\`\`\`json\n${String(invalidContent || '').slice(0, 60000)}\n\`\`\`` },
    { role: 'user', content: '请在保留原有正确内容的前提下，仅修复上述问题，并返回完整 JSON。' },
  ];
}

async function emitProgress(progressCallback: any, message: string): Promise<void> {
  if (!progressCallback) return;
  await Promise.resolve(progressCallback(message));
}

function normalizeJsonPayload(request: any, parsed: any): any {
  const normalized = request.normalizer ? request.normalizer(parsed) : parsed;
  if (request.validator) {
    request.validator(normalized);
  }
  return normalized;
}

function diagnosticRequestMeta(request: any, phase: 'primary' | 'repair', attemptNo: number) {
  const messages = Array.isArray(request?.messages) ? request.messages : [];
  const requestChars = messages.reduce((sum: number, item: any) => sum + String(item?.content || '').length, 0);
  const requestHash = createHash('sha256').update(JSON.stringify(messages)).digest('hex');
  return {
    phase,
    attemptNo,
    messageCount: messages.length,
    messageRoles: messages.map((item: any) => String(item?.role || 'unknown')),
    requestChars,
    requestHash,
  };
}

async function processDiagnosticJson(request: any, content: any, attemptId?: string): Promise<any> {
  const reporter = request?.diagnostic?.reporter;
  const stage = async (value: string, patch: any = {}) => {
    if (reporter && attemptId) await reporter.recordAttemptStage(attemptId, value, patch);
  };
  let parsed: any;
  try {
    await stage('parse', { responseChars: String(content ?? '').length });
    parsed = parseJsonContent(content);
  } catch (error: any) {
    error.diagnosticIssue = classifyDiagnosticError(error, 'parse');
    throw error;
  }
  let normalized: any;
  try {
    await stage('normalize', { responseShape: summarizeResponseShape(parsed) });
    normalized = request.normalizer ? request.normalizer(parsed) : parsed;
  } catch (error: any) {
    error.diagnosticIssue = classifyDiagnosticError(error, 'normalize');
    throw error;
  }
  try {
    await stage('validate', { responseShape: summarizeResponseShape(normalized) });
    if (request.validator) request.validator(normalized);
    return normalized;
  } catch (error: any) {
    error.diagnosticIssue = classifyDiagnosticError(error, 'validate');
    throw error;
  }
}

function attachDiagnosticError(error: any, request: any, issue: any): any {
  error.diagnosticTraceId = request?.diagnostic?.context?.traceId;
  error.diagnosticCode = issue?.code;
  error.diagnosticStage = issue?.stage;
  error.diagnosticIssues = issue ? [issue] : [];
  return error;
}

// ---------- 文本 chat ----------

// 不把 tool_choice / tools / disable_tools 发往网关。
// 部分自定义网关对 tool_choice 不会返回可识别的「参数不支持」，而是在流式过程中给出
// Upstream service temporarily unavailable，降级循环捕捉不到，runWithAiRetry 还会把同一请求体再打最多 3 次。
function createChatRequestBody(config: any, request: any, options: { stream?: boolean; omitResponseFormat?: boolean } = {}): any {
  const body: any = { model: config.model_name, messages: request.messages };
  if (options.stream) body.stream = true;
  if (request.response_format && !options.omitResponseFormat) {
    body.response_format = request.response_format;
  }
  return body;
}

export function createChatRequestBodyForTest(config: any, request: any, options: { stream?: boolean; omitResponseFormat?: boolean } = {}) {
  return createChatRequestBody(config, request, options);
}

async function fetchChatCompletion(_app: any, config: any, body: any, options: { signal?: AbortSignal } = {}): Promise<any> {
  const controller = options.signal ? null : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), AI_REQUEST_TIMEOUT_MS) : null;
  const baseUrl = requireBaseUrl(config.base_url, '请先在设置中配置文本模型 Base URL');
  try {
    return await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createHeaders(config.api_key),
      body: JSON.stringify(body),
      signal: (options.signal || (controller?.signal as AbortSignal | undefined)) as any,
    });
  } catch (error: any) {
    throw markAiRequestError(error, { retryable: true });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function ensureTextAiResponseOk(response: any, fallbackMessage: string): Promise<void> {
  if (response.ok) return;
  throw await createAiHttpErrorFromResponse(response, fallbackMessage, {
    source: 'text-model',
    responseFormatUnsupportedChecker: isResponseFormatUnsupported,
  });
}

function appendStreamChoiceContent(choice: any, contentParts: string[]): void {
  const deltaContent = choice?.delta?.content;
  const messageContent = choice?.message?.content;
  const textContent = choice?.text;
  if (typeof deltaContent === 'string') { contentParts.push(deltaContent); return; }
  if (typeof messageContent === 'string') { contentParts.push(messageContent); return; }
  if (typeof textContent === 'string') { contentParts.push(textContent); }
}

function normalizeStreamPayloadError(error: any, fallbackMessage: string): string {
  if (!error) return fallbackMessage;
  if (typeof error === 'string') return error;
  return error.message || error.code || fallbackMessage;
}

async function readSseJsonDataLine(line: string, state: any, options: any): Promise<void> {
  const trimmed = String(line || '').trim();
  if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) return;
  const data = trimmed.slice(5).trim();
  if (!data) return;
  if (data === '[DONE]') { state.done = true; return; }
  let payload: any = null;
  try {
    payload = JSON.parse(data);
  } catch (error: any) {
    const parseError: any = new Error(`${options.parseErrorMessage || 'AI 流式响应解析失败'}：${error.message}`);
    parseError.raw_response_body = data;
    throw markAiRequestError(parseError, { retryable: true });
  }
  if (payload?.error && options.throwOnPayloadError !== false) {
    const streamError: any = new Error(normalizeStreamPayloadError(payload.error, options.failureMessage || 'AI 流式请求失败'));
    streamError.raw_response_payload = payload;
    streamError.raw_sse_data = data;
    throw markAiRequestError(streamError, { retryable: true });
  }
  await Promise.resolve(options.onPayload?.(payload));
}

async function readSseJsonStream(response: any, options: any = {}): Promise<void> {
  const reader = response.body?.getReader?.();
  if (!reader) {
    throw markAiRequestError(new Error(options.unreadableMessage || 'AI 流式响应不可读'), { retryable: true });
  }
  const decoder = new TextDecoder('utf-8');
  const state = { done: false };
  let buffer = '';
  while (!state.done) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      await readSseJsonDataLine(line, state, options);
      if (state.done) break;
    }
  }
  buffer += decoder.decode();
  if (!state.done && buffer.trim()) {
    const lines = buffer.split(/\r?\n/);
    for (const line of lines) {
      await readSseJsonDataLine(line, state, options);
      if (state.done) break;
    }
  }
}

async function readOpenAIChatStream(response: any): Promise<{ content: string; usage: any; responseData: any }> {
  const state = { usage: null as any, contentParts: [] as string[] };
  await readSseJsonStream(response, {
    unreadableMessage: 'AI 流式响应不可读',
    parseErrorMessage: 'AI 流式响应解析失败',
    failureMessage: 'AI 流式请求失败',
    onPayload(payload: any) {
      if (payload?.usage) state.usage = payload.usage;
      const choices = Array.isArray(payload?.choices) ? payload.choices : [];
      choices.forEach((choice: any) => appendStreamChoiceContent(choice, state.contentParts));
    },
  });
  const content = state.contentParts.join('');
  return { content, usage: state.usage, responseData: { stream: true, choices: [{ message: { content } }], usage: state.usage } };
}

async function requestTextAiNormal(app: any, config: any, requestBody: any, options: { signal?: AbortSignal }) {
  const response = await fetchChatCompletion(app, config, requestBody, { signal: options.signal });
  await ensureTextAiResponseOk(response, 'AI 请求失败');
  let responseData: any = null;
  try {
    responseData = await response.json();
  } catch (error: any) {
    throw markAiRequestError(error, { retryable: true });
  }
  return {
    content: responseData.choices?.[0]?.message?.content || '',
    usage: extractOpenAIUsage(responseData),
    responseData,
  };
}

async function requestTextAiStream(app: any, config: any, requestBody: any, options: { signal?: AbortSignal }) {
  const response = await fetchChatCompletion(app, config, requestBody, { signal: options.signal });
  await ensureTextAiResponseOk(response, 'AI 请求失败');
  return readOpenAIChatStream(response);
}

async function requestTextAi(app: any, config: any, requestBody: any, options: { signal?: AbortSignal; requestMode: 'stream' | 'normal' }) {
  if (options.requestMode === 'stream') return requestTextAiStream(app, config, requestBody, options);
  return requestTextAiNormal(app, config, requestBody, options);
}

async function chatWithConfig(app: any, config: any, request: any): Promise<string> {
  if (!config.api_key) throw new Error('请先在设置中配置文本模型 API Key');
  if (!config.model_name) throw new Error('请先在设置中配置文本模型名称');
  requireBaseUrl(config.base_url, '请先在设置中配置文本模型 Base URL');

  const requestId = createAiRequestId();
  const logTitle = resolveAiLogTitle(request, '文本请求');
  const requestMode = normalizeTextRequestMode(config);
  let requestBody = createChatRequestBody(config, request, { stream: requestMode === 'stream' });
  let responseData: any = null;
  let errorMessage = '';
  let analyticsTracked = false;
  const timeoutMs = normalizeRequestTimeoutMs(request);

  try {
    writeAiLog(app, config, {
      request_id: requestId, log_title: logTitle, type: 'chat-pending', request_mode: requestMode,
      url: `${trimBaseUrl(config.base_url)}/chat/completions`, request: requestBody, status: 'pending', created_at: new Date().toISOString(),
    });
    const result = await runWithAiRetry(() => runWithOperationTimeout(async (signal) => {
      try {
        return await requestTextAi(app, config, requestBody, { signal, requestMode });
      } catch (error: any) {
        if (!request.response_format || !error.responseFormatUnsupported) throw error;
        requestBody = createChatRequestBody(config, request, { omitResponseFormat: true, stream: requestMode === 'stream' });
        return requestTextAi(app, config, requestBody, { signal, requestMode });
      }
    }, timeoutMs, request.signal));

    responseData = result.responseData;
    recordTextTokenStats(config, result.usage);
    trackAiRequest(app, config, { ai_request_type: 'text', usage: result.usage });
    analyticsTracked = true;
    const content = result.content || '';
    writeAiLog(app, config, {
      request_id: requestId, log_title: logTitle, type: 'chat', request_mode: requestMode,
      url: `${trimBaseUrl(config.base_url)}/chat/completions`, request: requestBody, response: responseData, content, created_at: new Date().toISOString(),
    });
    return content;
  } catch (error: any) {
    errorMessage = error.name === 'AbortError' ? request.timeout_message || `AI 请求超时（${timeoutMs / 1000} 秒）` : error.message;
    if (!analyticsTracked) {
      recordTextTokenStats(config, null);
      trackAiRequest(app, config, { ai_request_type: 'text' });
      analyticsTracked = true;
    }
    writeAiLog(app, config, {
      request_id: requestId, log_title: logTitle, type: 'chat-error', request_mode: requestMode,
      url: `${trimBaseUrl(config.base_url)}/chat/completions`, request: requestBody,
      response: getAiErrorLogResponse(error, responseData), error: getAiErrorLogError(error, errorMessage), created_at: new Date().toISOString(),
    });
    const wrappedError: any = new Error(errorMessage || 'AI 请求失败');
    if (error.status || error.statusCode) {
      wrappedError.status = error.status || error.statusCode;
      wrappedError.statusCode = error.status || error.statusCode;
    }
    copyRawAiErrorResponse(error, wrappedError);
    copyAiRequestErrorMeta(error, wrappedError);
    markAiRequestError(wrappedError, { retryable: false });
    emitAiHttpError(wrappedError, {}, { projectId: config?.__sseProjectId });
    throw wrappedError;
  }
}

// ---------- requestJson（带重试 + 修复） ----------

async function repairJsonResponse(app: any, config: any, invalidContent: any, issues: string[], temperature: number, responseFormat: any, progressCallback: any, progressLabel: string, repairMessagesBuilder: any, logTitle: string, chat = chatWithConfig, signal?: AbortSignal): Promise<string> {
  await emitProgress(progressCallback, `${progressLabel}格式校验失败，正在基于当前结果进行修复。`);
  return chat(app, config, {
    messages: repairMessagesBuilder ? repairMessagesBuilder({ invalidContent, issues, progressLabel }) : buildJsonRepairMessages(invalidContent, issues, progressLabel),
    temperature,
    response_format: responseFormat,
    logTitle: logTitle ? `${logTitle}修复` : `${progressLabel}修复`,
    signal,
  });
}

function isUpstreamRequestFailure(error: any): boolean {
  return Boolean(error?.isAiRequestError || Number(error?.status || error?.statusCode) >= 400
    || error?.code === 'AI_QUEUE_SCOPE_PAUSED' || isRetryableAiRequestError(error));
}

async function parseOrRepairJsonResponseWithConfig(app: any, config: any, request: any, content: any, chat = chatWithConfig): Promise<any> {
  const temperature = request.temperature ?? 0.7;
  const responseFormat = request.response_format || { type: 'json_object' };
  const progressLabel = request.progressLabel || 'JSON结果';
  const failureMessage = request.failureMessage || '模型返回的 JSON 数据格式无效';
  const logTitle = resolveAiLogTitle(request, progressLabel);
  const reporter = request?.diagnostic?.reporter;
  const traceId = request?.diagnostic?.context?.traceId;
  const primaryId = reporter && traceId
    ? await reporter.startAttempt(traceId, diagnosticRequestMeta(request, 'primary', 1))
    : undefined;
  try {
    const value = await processDiagnosticJson(request, content, primaryId);
    if (reporter && primaryId) await reporter.completeAttempt(primaryId, { responseChars: String(content ?? '').length, responseShape: summarizeResponseShape(value) });
    return value;
  } catch (error: any) {
    const issue = error.diagnosticIssue || classifyDiagnosticError(error, 'parse');
    if (reporter && primaryId && traceId) await reporter.failAttempt(traceId, primaryId, issue, content);
    const issues = formatJsonIssues(error);
    const repairMessages = request.repairMessagesBuilder
      ? request.repairMessagesBuilder({ invalidContent: content, issues, progressLabel })
      : buildJsonRepairMessages(content, issues, progressLabel, request.messages);
    const repairId = reporter && traceId
      ? await reporter.startAttempt(traceId, diagnosticRequestMeta({ messages: repairMessages }, 'repair', 1))
      : undefined;
    let repairedContent: any;
    try {
      repairedContent = await repairJsonResponse(app, config, content, issues, temperature, responseFormat, request.progressCallback, progressLabel, () => repairMessages, logTitle, chat, request.signal);
      const value = await processDiagnosticJson(request, repairedContent, repairId);
      if (reporter && repairId) await reporter.completeAttempt(repairId, { responseChars: String(repairedContent ?? '').length, responseShape: summarizeResponseShape(value) });
      return value;
    } catch (repairError: any) {
      const requestFailed = isUpstreamRequestFailure(repairError);
      const repairIssue = repairError.diagnosticIssue || classifyDiagnosticError(repairError, requestFailed ? 'request' : 'repair');
      if (reporter && repairId && traceId) await reporter.failAttempt(traceId, repairId, repairIssue, repairedContent ?? repairError?.raw_response_body);
      if (requestFailed) throw attachDiagnosticError(repairError, request, repairIssue);
      throw attachDiagnosticError(new Error(failureMessage), request, repairIssue);
    }
  }
}

export function parseOrRepairJsonResponseWithConfigForTest(app: any, config: any, request: any, content: any, chat: any): Promise<any> {
  return parseOrRepairJsonResponseWithConfig(app, config, request, content, chat);
}

async function collectJsonResponseWithConfig(app: any, config: any, request: any, chat = chatWithConfig): Promise<any> {
  const maxRetries = request.max_retries ?? 2;
  const totalAttempts = maxRetries + 1;
  const temperature = request.temperature ?? 0.7;
  const responseFormat = request.response_format || { type: 'json_object' };
  const progressLabel = request.progressLabel || 'JSON结果';
  const failureMessage = request.failureMessage || '模型返回的 JSON 数据格式无效';
  const logTitle = resolveAiLogTitle(request, progressLabel);
  let lastError: any = null;
  for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
    const reporter = request?.diagnostic?.reporter;
    const traceId = request?.diagnostic?.context?.traceId;
    const primaryId = reporter && traceId
      ? await reporter.startAttempt(traceId, diagnosticRequestMeta(request, 'primary', attempt + 1))
      : undefined;
    let content: any;
    try {
      content = await chat(app, config, {
        messages: request.messages, temperature, response_format: responseFormat,
        timeout_ms: request.timeout_ms, timeout_message: request.timeout_message, logTitle, signal: request.signal,
      });
    } catch (requestError: any) {
      const requestIssue = classifyDiagnosticError(requestError, 'request');
      if (reporter && primaryId && traceId) await reporter.failAttempt(traceId, primaryId, requestIssue, requestError?.raw_response_body);
      throw attachDiagnosticError(requestError, request, requestIssue);
    }
    try {
      if (reporter && primaryId) await reporter.recordAttemptStage(primaryId, 'response', { responseChars: String(content ?? '').length });
      const value = await processDiagnosticJson(request, content, primaryId);
      if (reporter && primaryId) await reporter.completeAttempt(primaryId, { responseChars: String(content ?? '').length, responseShape: summarizeResponseShape(value) });
      return value;
    } catch (error: any) {
      lastError = error;
      const issue = error.diagnosticIssue || classifyDiagnosticError(error, 'parse');
      if (reporter && primaryId && traceId) await reporter.failAttempt(traceId, primaryId, issue, content);
      const issues = formatJsonIssues(error);
      const repairMessages = request.repairMessagesBuilder
        ? request.repairMessagesBuilder({ invalidContent: content, issues, progressLabel })
        : buildJsonRepairMessages(content, issues, progressLabel, request.messages);
      const repairId = reporter && traceId
        ? await reporter.startAttempt(traceId, diagnosticRequestMeta({ messages: repairMessages }, 'repair', attempt + 1))
        : undefined;
      let repairedContent: any;
      try {
        repairedContent = await repairJsonResponse(app, config, content, issues, temperature, responseFormat, request.progressCallback, progressLabel, () => repairMessages, logTitle, chat, request.signal);
        if (reporter && repairId) await reporter.recordAttemptStage(repairId, 'response', { responseChars: String(repairedContent ?? '').length });
        const value = await processDiagnosticJson(request, repairedContent, repairId);
        if (reporter && repairId) await reporter.completeAttempt(repairId, { responseChars: String(repairedContent ?? '').length, responseShape: summarizeResponseShape(value) });
        return value;
      } catch (repairError: any) {
        lastError = repairError;
        const requestFailed = isUpstreamRequestFailure(repairError);
        const repairIssue = repairError.diagnosticIssue || classifyDiagnosticError(repairError, requestFailed ? 'request' : 'repair');
        if (reporter && repairId && traceId) await reporter.failAttempt(traceId, repairId, repairIssue, repairedContent ?? repairError?.raw_response_body);
        if (requestFailed) throw attachDiagnosticError(repairError, request, repairIssue);
        if (attempt === maxRetries) {
          await emitProgress(request.progressCallback, `${progressLabel}连续 ${totalAttempts} 次校验失败。`);
          throw attachDiagnosticError(new Error(failureMessage), request, repairIssue);
        }
        await emitProgress(request.progressCallback, `${progressLabel}第 ${attempt + 1}/${totalAttempts} 次校验失败，正在重试。`);
      }
    }
  }
  throw attachDiagnosticError(new Error(lastError?.message || failureMessage), request, lastError?.diagnosticIssue);
}

export function collectJsonResponseWithConfigForTest(app: any, config: any, request: any, chat: any): Promise<any> {
  return collectJsonResponseWithConfig(app, config, request, chat);
}

// ---------- listModels ----------

export async function listModelsWithConfig(config: any): Promise<{ success: boolean; message: string; models: string[] }> {
  if (!config.api_key) return { success: false, message: '请先填写文本模型 API Key', models: [] };
  if (!trimBaseUrl(config.base_url)) return { success: false, message: '请先填写文本模型 Base URL', models: [] };
  let data: any = null;
  try {
    data = await runWithAiRetry(async () => {
      let response: any = null;
      try {
        response = await fetch(`${trimBaseUrl(config.base_url)}/models`, { method: 'GET', headers: createHeaders(config.api_key) });
      } catch (error: any) {
        throw markAiRequestError(error, { retryable: true });
      }
      await ensureOk(response, '获取模型列表失败');
      try {
        return await response.json();
      } catch (error: any) {
        throw markAiRequestError(error, { retryable: true });
      }
    });
  } catch (error: any) {
    emitAiHttpError(error, {}, { projectId: config?.__sseProjectId });
    throw error;
  }
  return {
    success: true,
    message: '模型列表已更新',
    models: Array.isArray(data?.data) ? data.data.map((item: any) => item.id).filter(Boolean) : [],
  };
}
export interface AiService {
  chat: (config: any, request: any) => Promise<string>;
  requestJson: (config: any, request: any) => Promise<any>;
  collectJsonResponse: (config: any, request: any) => Promise<any>;
  parseJsonResponseContent: (config: any, request: any, content: any) => Promise<any>;
  listModels: (config: any) => Promise<{ success: boolean; message: string; models: string[] }>;
  getTextQueueStatus: () => any;
  pauseQueueScope: (scopeId: string) => number;
  resumeQueueScope: (scopeId: string) => void;
}

// 进程内单例 aiService（路由复用，队列跨请求共享）。
let singleton: AiService | null = null;
export function getAiService(): AiService {
  if (singleton) return singleton;
  // 上游并发池上限：进程内单例、跨用户共享。默认 24（env AI_TEXT_QUEUE_LIMIT 可调）。
  // 单任务并发（contentConcurrency）默认 24 会吃满；多用户/多项目并发时共用此池。
  // getLimit 走 getLiveTextRequestQueueLimit：设置页改 text_request_queue_limit 后热生效，无需重启。
  const AI_TEXT_QUEUE_LIMIT = (() => {
    const raw = Number(process.env.AI_TEXT_QUEUE_LIMIT);
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 24;
  })();
  const textRequestQueue = createAiRequestQueue({ defaultLimit: AI_TEXT_QUEUE_LIMIT, getLimit: getLiveTextRequestQueueLimit });

  function getQueueScopeId(request: any): string {
    return String(request?.queueScopeId || request?.queue_scope_id || '').trim();
  }

  function enqueueTextRequest(request: any, runner: (ctx: { attempt: number; maxAttempts: number; signal: AbortSignal }) => Promise<any>): Promise<any> {
    return textRequestQueue.enqueue(runner, { scopeId: getQueueScopeId(request) });
  }

  singleton = {
    async chat(config: any, request: any): Promise<string> {
      return enqueueTextRequest(request, async ({ signal }) => chatWithConfig(STUB_APP, config, { ...request, signal }));
    },
    async requestJson(config: any, request: any): Promise<any> {
      return enqueueTextRequest(request, async ({ signal }) => collectJsonResponseWithConfig(STUB_APP, config, { ...request, signal }));
    },
    async collectJsonResponse(config: any, request: any): Promise<any> {
      return enqueueTextRequest(request, async ({ signal }) => collectJsonResponseWithConfig(STUB_APP, config, { ...request, signal }));
    },
    async parseJsonResponseContent(config: any, request: any, content: any): Promise<any> {
      return enqueueTextRequest(request, async ({ signal }) => parseOrRepairJsonResponseWithConfig(STUB_APP, config, { ...request, signal }, content));
    },
    async listModels(config: any): Promise<{ success: boolean; message: string; models: string[] }> {
      return listModelsWithConfig(config);
    },
    getTextQueueStatus() { return textRequestQueue.getStatus(); },
    pauseQueueScope(scopeId: string) { return textRequestQueue.pauseScope(scopeId); },
    resumeQueueScope(scopeId: string) { textRequestQueue.resumeScope(scopeId); },
  };
  return singleton;
}
