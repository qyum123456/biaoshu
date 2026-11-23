export interface TextTokenStats {
  request_count: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cached_tokens: number;
  cache_ratio: number;
}

interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cached_tokens: number;
}

const totals = {
  request_count: 0,
  input_tokens: 0,
  output_tokens: 0,
  total_tokens: 0,
  cached_tokens: 0,
};

function snapshot(): TextTokenStats {
  const cacheRatio = totals.input_tokens > 0 ? totals.cached_tokens / totals.input_tokens : 0;
  return { ...totals, cache_ratio: cacheRatio };
}

export function recordTextTokenUsage(usage: TokenUsage): void {
  if (!usage.prompt_tokens && !usage.completion_tokens && !usage.total_tokens) return;
  totals.request_count += 1;
  totals.input_tokens += usage.prompt_tokens;
  totals.output_tokens += usage.completion_tokens;
  totals.total_tokens += usage.total_tokens;
  totals.cached_tokens += usage.cached_tokens;
}

export function getTextTokenStats(): TextTokenStats {
  return snapshot();
}

export function resetTextTokenStats(): TextTokenStats {
  totals.request_count = 0;
  totals.input_tokens = 0;
  totals.output_tokens = 0;
  totals.total_tokens = 0;
  totals.cached_tokens = 0;
  return snapshot();
}
