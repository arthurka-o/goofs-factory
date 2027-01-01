const tokens = n => Number.isSafeInteger(n) && n >= 0;

export function usageTotals() {
  return {
    calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, durationMs: 0,
    missingUsageCalls: 0, estimatedUsageCalls: 0,
    cachedInputTokens: 0, cachePromptInputTokens: 0,
    cacheReportedCalls: 0, cacheInvalidCalls: 0, cacheUnknownCalls: 0,
  };
}

export function addUsage(totals, call) {
  const { inputTokens: input, outputTokens: output, cachedInputTokens: cached } = call;
  totals.calls += 1;
  if (!tokens(input) || !tokens(output)) totals.missingUsageCalls += 1;
  if (call.estimated) totals.estimatedUsageCalls += 1;
  if (tokens(input)) totals.inputTokens += input;
  if (tokens(output)) totals.outputTokens += output;
  totals.totalTokens = totals.inputTokens + totals.outputTokens;
  if (Number.isFinite(call.durationMs)) totals.durationMs += call.durationMs;
  if (cached == null && call.cacheInvalid == null) {
    totals.cacheUnknownCalls += 1;
    return;
  }
  totals.cacheReportedCalls += 1;
  if (call.cacheInvalid != null || !tokens(input) || !tokens(cached) || cached > input) {
    totals.cacheInvalidCalls += 1;
    return;
  }
  totals.cachePromptInputTokens += input;
  totals.cachedInputTokens += cached;
}

export function finishUsage(totals) {
  totals.knownFreshInputTokens = totals.cachePromptInputTokens - totals.cachedInputTokens;
  totals.unknownCacheInputTokens = totals.inputTokens - totals.cachePromptInputTokens;
  totals.cacheHitRate = totals.cachePromptInputTokens > 0
    ? totals.cachedInputTokens / totals.cachePromptInputTokens : null;
  totals.cacheReportingCoverage = totals.calls > 0 ? totals.cacheReportedCalls / totals.calls : null;
  return totals;
}

export function tokenCost(totals, rates) {
  if (!rates) return { estimatedUsd: null };
  if (totals.missingUsageCalls || !totals.calls) return { estimatedUsd: null, estimatedUsdLow: null, estimatedUsdHigh: null };
  const cached = rates.cachedInput ?? rates.input;
  const known = totals.knownFreshInputTokens * rates.input + totals.cachedInputTokens * cached + totals.outputTokens * rates.output;
  const low = (known + totals.unknownCacheInputTokens * Math.min(cached, rates.input)) / 1e6;
  const high = (known + totals.unknownCacheInputTokens * Math.max(cached, rates.input)) / 1e6;
  return { estimatedUsd: low === high ? low : null, estimatedUsdLow: low, estimatedUsdHigh: high };
}

export function benchmarkRates(options) {
  const input = options["input-usd-per-million"];
  const output = options["output-usd-per-million"];
  const cached = options["cached-input-usd-per-million"];
  if ([input, output, cached].every(n => n === undefined)) return null;
  const prices = cached === undefined ? [input, output] : [input, output, cached];
  if (prices.some(n => typeof n !== "string" || !n.trim() || !Number.isFinite(Number(n)) || Number(n) < 0)) {
    throw new Error("supply non-negative USD rates for input and output, plus an optional cached input rate");
  }
  return { input: Number(input), output: Number(output), ...(cached === undefined ? {} : { cachedInput: Number(cached) }) };
}
