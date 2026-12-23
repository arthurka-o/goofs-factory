import { createHash, createHmac, createPrivateKey, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { createServer } from "node:http";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { startPostgres } from "../lib/postgres.mjs";
import { startServer } from "../lib/server.mjs";
import { assert, assertEqual, canonicalJson, freePort, readJson, sha256Hex, waitFor } from "../lib/util.mjs";

const b64url = (buffer) => buffer.toString("base64url");

function publicKeyFromSeed(seedHex) {
  const seed = Buffer.from(seedHex, "hex");
  const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
  return createPublicKey(createPrivateKey({ key: der, format: "der", type: "pkcs8" }));
}

function scanTreeFor(dir, needle) {
  const hits = [];
  const visit = (path) => {
    const stat = statSync(path);
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) visit(join(path, name));
      return;
    }
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024) return;
    const data = readFileSync(path);
    if (data.includes(needle)) hits.push(path);
  };
  visit(dir);
  return hits;
}

export default async function run() {
  const postgres = await startPostgres();
  const diagnostics = join(postgres.root, "diagnostics");
  const databaseName = "goofs_e2e_" + randomBytes(6).toString("hex");
  const seedHex = randomBytes(32).toString("hex");
  const secretPrompt = "E2E_PROMPT_SENTINEL_" + randomBytes(12).toString("hex");
  const secretTts = "E2E_TTS_SENTINEL_" + randomBytes(12).toString("hex");
  let server;
  const ttsVendorPort = await freePort();
  const receivedTts = [];
  const ttsVendor = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/tts/speak") {
      res.statusCode = 404;
      res.end();
      return;
    }
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      let parsed = {};
      try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
      receivedTts.push(parsed);
      const text = typeof parsed.text === "string" ? parsed.text : "";
      const body = JSON.stringify({
        audio_url: "http://127.0.0.1:" + ttsVendorPort + "/audio/1.mp3",
        duration_ms: text.length * 50,
        characters: text.length,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
    });
  });
  await new Promise((resolve, reject) => {
    ttsVendor.once("error", reject);
    ttsVendor.listen(ttsVendorPort, "127.0.0.1", resolve);
  });
  try {
    server = await startServer({
      databaseUrl: postgres.url(databaseName),
      signingKeyHex: seedHex,
      createDatabase: true,
      testControlKey: "e2e-control-key",
      adminToken: "e2e-admin-token",
      env: {
        TTS_BASE_URL: "http://127.0.0.1:" + ttsVendorPort,
        LLM_REASONING_EFFORT: "default",
        LLM_MAX_OUTPUT_TOKENS: "1024",
        GATEWAY_MAX_REQUEST_BYTES: "131072",
        GATEWAY_UPSTREAM_TIMEOUT_MS: "5000",
        CONCURRENCY_LIMIT: "2",
        GOOFS_SERVER_DIAGNOSTICS_DIR: diagnostics,
        GOOFS_DIAGNOSTICS: "1",
      },
    });
    let base = server.base;
    const pubKey = publicKeyFromSeed(seedHex);

    const request = async (method, path, options = {}) => {
      const headers = { ...(options.headers || {}) };
      let body;
      if (options.rawBody !== undefined) {
        body = options.rawBody;
      } else if (options.body !== undefined) {
        headers["content-type"] = "application/json";
        body = JSON.stringify(options.body);
      }
      const response = await fetch(path.startsWith("http") ? path : base + path, {
        method,
        headers,
        body,
        redirect: options.redirect ?? "manual",
      });
      if (options.raw) return response;
      const parsed = await readJson(response);
      return parsed;
    };

    const diagnosticsText = () => readdirSync(diagnostics)
      .filter((name) => /^events-\d+\.jsonl$/.test(name))
      .map((name) => readFileSync(join(diagnostics, name), "utf8"))
      .join("\n");
    const diagnosticsRows = () => diagnosticsText().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const diagnosticRow = (rows, event, requestId) =>
      rows.find((row) => row.event === event && row.requestId === requestId);

    const health = await request("GET", "/healthz");
    assertEqual(health.status, 200, "healthz returns 200");
    assert(health.body.ok === true && health.body.killSwitch === false && health.body.version, "healthz reports ok, version and kill switch off");

    const pkce = () => {
      const verifier = b64url(randomBytes(48));
      const challenge = b64url(createHash("sha256").update(verifier).digest());
      const redirect = "http://127.0.0.1:53682/callback";
      return { verifier, challenge, redirect };
    };
    const authorize = async (state = "state-e2e") => {
      const { verifier, challenge, redirect } = pkce();
      const start = await request("GET", "/v1/auth/authorize?redirectUri=" + encodeURIComponent(redirect) + "&codeChallenge=" + challenge + "&codeChallengeMethod=S256&state=" + encodeURIComponent(state));
      assertEqual(start.status, 200, "authorize start returns 200");
      assert(start.body.authorizationUrl && start.body.state === state && start.body.codeChallenge === challenge, "authorize start returns URL, state and challenge");
      const browser = await request("GET", start.body.authorizationUrl, { raw: true });
      assert(browser.status === 302 || browser.status === 303, "browser authorize step redirects");
      const location = browser.headers.get("location") || "";
      const code = new URL(location, base).searchParams.get("code");
      assert(code && code.length === 64, "redirect carries a 64 character authorization code");
      const token = await request("POST", "/v1/auth/token", { body: { code, codeVerifier: verifier, redirectUri: redirect } });
      assertEqual(token.status, 200, "PKCE token exchange succeeds");
      assert(token.body.sessionToken && token.body.refreshToken && token.body.accountId, "token response carries session, refresh token and account");
      return { token: token.body, code, verifier, redirect };
    };

    const first = await authorize("state-1");
    const replayCode = await request("POST", "/v1/auth/token", { body: { code: first.code, codeVerifier: first.verifier, redirectUri: first.redirect } });
    assertEqual(replayCode.status, 401, "an authorization code is single use");
    const bearer = { authorization: "Bearer " + first.token.sessionToken };
    const sessionInfo = await request("GET", "/v1/auth/session", { headers: bearer });
    assertEqual(sessionInfo.status, 200, "session route answers with the bearer token");
    assert(sessionInfo.body.accountId === first.token.accountId && sessionInfo.body.plan === "pro", "test account is pro and matches the token");
    const refreshed = await request("POST", "/v1/auth/refresh", { body: { refreshToken: first.token.refreshToken } });
    assertEqual(refreshed.status, 200, "refresh rotates the session");
    assert(refreshed.body.sessionToken !== first.token.sessionToken && refreshed.body.refreshToken !== first.token.refreshToken, "refresh returns a new session and refresh token");
    const oldSession = await request("GET", "/v1/auth/session", { headers: bearer });
    assertEqual(oldSession.status, 401, "the rotated-away session token is refused");
    const reusedRefresh = await request("POST", "/v1/auth/refresh", { body: { refreshToken: first.token.refreshToken } });
    assertEqual(reusedRefresh.status, 401, "a reused refresh token is refused");
    const afterReuse = await request("GET", "/v1/auth/session", { headers: { authorization: "Bearer " + refreshed.body.sessionToken } });
    assertEqual(afterReuse.status, 401, "refresh token reuse revokes the whole session");

    const second = await authorize("state-2");
    const auth = { authorization: "Bearer " + second.token.sessionToken };
    const sessions = await request("GET", "/v1/sessions", { headers: auth });
    assertEqual(sessions.status, 200, "sessions route lists live sessions");
    assert(sessions.body.sessions.some((entry) => entry.current === true), "sessions marks the current session");
    const currentSessionId = sessions.body.sessions.find((entry) => entry.current).sessionId;
    const revoked = await request("POST", "/v1/auth/revoke", { headers: auth, body: { sessionId: currentSessionId } });
    assert(revoked.status === 200 && revoked.body.revoked === true, "POST /v1/auth/revoke revokes a session");
    assertEqual((await request("GET", "/v1/auth/session", { headers: auth })).status, 401, "a revoked session token is refused");

    const live = await authorize("state-3");
    const liveAuth = { authorization: "Bearer " + live.token.sessionToken };
    const accountId = live.token.accountId;

    const llmBody = {
      requestId: "req-llm-e2e-1",
      idempotencyKey: "idem-llm-e2e-1",
      operation: "llm.complete",
      model: "default",
      input: { _tag: "llm.complete", messages: [{ role: "user", content: secretPrompt }] },
      maxTokens: 128,
    };
    const llm = await request("POST", "/v1/gateway", { headers: liveAuth, body: llmBody });
    assertEqual(llm.status, 200, "managed LLM gateway call succeeds");
    assert(llm.body.output?._tag === "llm.complete" && typeof llm.body.output.text === "string" && llm.body.finishReason === "stop", "gateway returns an llm.complete output");
    assert(llm.body.usage.inputTokens > 0 && llm.body.usage.outputTokens > 0 && llm.body.usage.estimated === false, "gateway reports vendor token usage");
    const llmReplay = await request("POST", "/v1/gateway", { headers: liveAuth, body: llmBody });
    assertEqual(llmReplay.status, 200, "idempotent replay succeeds");
    assertEqual(llmReplay.body, llm.body, "idempotent replay returns the same result");
    const ledger = await request("GET", "/v1/gateway/usage", { headers: liveAuth });
    assertEqual(ledger.status, 200, "gateway usage ledger answers");
    const llmEntries = ledger.body.entries.filter((entry) => entry.requestId === llmBody.requestId);
    assert(llmEntries.some((entry) => entry.kind === "reserve"), "LLM ledger holds a reserve entry");
    assert(llmEntries.some((entry) => entry.kind === "settle"), "LLM ledger holds a settle entry");
    assert(llmEntries.some((entry) => entry.kind === "refund"), "LLM ledger holds a refund entry");
    const reserve = llmEntries.find((entry) => entry.kind === "reserve");
    const settle = llmEntries.find((entry) => entry.kind === "settle");
    const refund = llmEntries.find((entry) => entry.kind === "refund");
    assert(reserve.units >= settle.units && refund.units === reserve.units - settle.units, "reserve = settle + refund in the usage ledger");
    assertEqual(llm.body.requestId, llmBody.requestId, "the gateway result echoes the request ID");
    assert(Number.isInteger(ledger.body.spendMicroCents) && ledger.body.spendMicroCents > 0, "the usage ledger reports the settled spend");
    const llmRow = diagnosticRow(diagnosticsRows(), "gateway.response", llmBody.requestId);
    assert(llmRow, "the managed LLM answer is in the diagnostics");
    assertEqual(llmRow.route, "/v1/gateway", "the LLM diagnostic names its route");
    assertEqual(llmRow.operation, "llm.complete", "the LLM diagnostic names its operation");
    assertEqual(llmRow.model, "default", "the LLM diagnostic names the allowlisted model");
    assertEqual(llmRow.native, false, "the managed route is not native");
    assertEqual(llmRow.effort, "default", "the managed route records the configured effort");
    assertEqual(llmRow.maxTokens, 128, "the LLM diagnostic records the effective token limit");
    assertEqual(llmRow.requestedMaxTokens, 128, "the LLM diagnostic records the requested token limit");
    assertEqual(llmRow.configuredMaxOutputTokens, 1024, "the LLM diagnostic records the configured token limit");
    assertEqual(llmRow.maxRequestBytes, 131072, "the LLM diagnostic records the request size limit");
    assertEqual(llmRow.upstreamTimeoutMs, 5000, "the LLM diagnostic records the upstream timeout");
    assertEqual(llmRow.inputTokens, llm.body.usage.inputTokens, "the diagnostic input tokens match the answer");
    assertEqual(llmRow.outputTokens, llm.body.usage.outputTokens, "the diagnostic output tokens match the answer");
    assertEqual(llmRow.characters, null, "an LLM answer records no character usage");
    assertEqual(llmRow.estimated, llm.body.usage.estimated, "the diagnostic usage flag matches the answer");
    assertEqual(llmRow.outputTag, "llm.complete", "the diagnostic names the output tag");
    assertEqual(llmRow.outputShape, "text", "the diagnostic names the output shape");
    assertEqual(llmRow.finishReason, "stop", "the diagnostic names the finish reason");
    assertEqual(llmRow.toolNames, [], "a text answer names no tools");
    assertEqual(llmRow.argumentLengths, [], "a text answer has no argument lengths");
    assertEqual(llmRow.logRef, reserve.reservationId, "the answer diagnostic points at its reservation");
    assertEqual(llmRow.reservedUnits, reserve.units, "the diagnostic records the reserved units");
    assertEqual(llmRow.settledUnits, settle.units, "the diagnostic records the settled units");
    assertEqual(llmRow.vendorReported, true, "the diagnostic records vendor-reported usage");
    assertEqual(llmRow.cachedInputTokens, Math.floor(llmRow.inputTokens / 2), "the diagnostic keeps the provider-reported cached input tokens");
    assert(Number.isInteger(llmRow.elapsedMs) && llmRow.elapsedMs >= 0, "the diagnostic records elapsed time");
    const replayRow = diagnosticsRows()
      .filter((row) => row.event === "gateway.response" && row.requestId === llmBody.requestId).at(-1);
    assertEqual(replayRow.replayed, true, "the replay is marked in the diagnostics");
    assertEqual(replayRow.logRef, undefined, "a replay records no new reservation");
    assertEqual(replayRow.cachedInputTokens, undefined, "a replay repeats no provider cache figure");
    const ledgerCountAfterReplay = ledger.body.entries.length;

    const nativeCall = (key, history, path = "/v2/gateway/llm/complete", headers = liveAuth, prompt = llmBody.input.messages) => request("POST", path, {
      headers,
      body: {
        ...llmBody, model: path.startsWith("/v2/") ? "DeepSeek-Flash" : llmBody.model,
        requestId: "req-native-" + key, idempotencyKey: "idem-native-" + key,
        input: {
          ...llmBody.input, messages: [...prompt, ...history],
          tools: [{ name: "fixture_write", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } } } }],
        },
      },
    });
    const native = await nativeCall("first", []);
    assertEqual(native.status, 200, "native route accepts a tool-only response");
    const calls = native.body.output.toolCalls;
    const source = "// source line\n".repeat(300);
    assertEqual(calls, [{ id: "fixture_call", name: "fixture_write", arguments: { content: source, path: "logic.ts" } }], "managed tool ID and full source survive");
    const assistant = { role: "assistant", content: "", toolCalls: calls };
    const result = { role: "tool", content: "listed", toolCallId: calls[0].id };
    const paired = await nativeCall("next", [assistant, result]);
    assert(paired.status === 200 && paired.body.output.text === "paired", "upstream saw exact paired native messages");
    assert(paired.body.usage.estimated && paired.body.usage.inputTokens > native.body.usage.inputTokens, "fallback usage includes history");
    const legacy = await nativeCall("legacy", [], "/v1/gateway/llm/complete");
    assert(legacy.status === 200 && !("id" in legacy.body.output.toolCalls[0]), "legacy responses preserve their strict schema");
    const deepseek = await request("POST", "/v2/gateway/llm/complete", {
      headers: liveAuth,
      body: {
        ...llmBody, model: "DeepSeek-Flash",
        requestId: "req-cache-deepseek", idempotencyKey: "idem-cache-deepseek",
        input: { _tag: "llm.complete", messages: [{ role: "user", content: "cache shape" }] },
      },
    });
    assertEqual(deepseek.status, 200, "native route accepts a plain DeepSeek turn");
    const noUsage = await request("POST", "/v1/gateway", {
      headers: liveAuth,
      body: { ...llmBody, model: "fake-llm-no-usage", requestId: "req-cache-no-usage", idempotencyKey: "idem-cache-no-usage" },
    });
    assertEqual(noUsage.status, 200, "a vendor answer without usage still completes");
    const cacheCall = async (key, sentinel) => {
      const requestId = "req-cache-" + key;
      const answer = await request("POST", "/v1/gateway", {
        headers: liveAuth,
        body: {
          ...llmBody, requestId, idempotencyKey: "idem-cache-" + key,
          input: { ...llmBody.input, messages: [{ role: "user", content: sentinel }] },
        },
      });
      assertEqual(answer.status, 200, "cache metadata never fails the call: " + key);
      return diagnosticRow(diagnosticsRows(), "gateway.response", requestId);
    };
    const aboveRow = await cacheCall("above", "cache_above_prompt");
    assert(aboveRow, "the above-prompt cache answer is in the diagnostics");
    assertEqual(aboveRow.cacheInvalid, "above_prompt", "a cached count above the prompt is flagged");
    assertEqual(aboveRow.cachedInputTokens, aboveRow.inputTokens + 100, "the flagged count is kept as metadata");
    const negativeRow = await cacheCall("negative", "cache_negative");
    assert(negativeRow, "the negative cache answer is in the diagnostics");
    assertEqual(negativeRow.cachedInputTokens, -5, "a negative cached count is kept as metadata");
    assertEqual(negativeRow.cacheInvalid, "negative", "a negative cached count is flagged");
    const malformedRow = await cacheCall("malformed", "cache_malformed");
    assert(malformedRow, "the malformed cache answer is in the diagnostics");
    assertEqual(malformedRow.cachedInputTokens, undefined, "a malformed cached count carries no number");
    assertEqual(malformedRow.cacheInvalid, "non_integer", "a malformed cached count is flagged");
    const noPromptRow = await cacheCall("no-prompt", "cache_no_prompt");
    assert(noPromptRow, "the omitted-prompt cache answer is in the diagnostics");
    assertEqual(noPromptRow.cachedInputTokens, undefined, "an omitted prompt count drops the cache figure");
    assertEqual(noPromptRow.cacheInvalid, undefined, "an omitted prompt count is not a malformed count");
    assertEqual(noPromptRow.estimated, true, "an omitted prompt count is estimated");
    const nativeRows = diagnosticsRows();
    const nativeRow = diagnosticRow(nativeRows, "gateway.response", "req-native-first");
    assert(nativeRow, "the native tool answer is in the diagnostics");
    assertEqual(nativeRow.route, "/v2/gateway/llm/complete", "the native diagnostic names its route");
    assertEqual(nativeRow.native, true, "the native diagnostic is marked native");
    assertEqual(nativeRow.effort, "none", "native DeepSeek-Flash records effort none");
    assertEqual(nativeRow.maxTokens, 128, "the native diagnostic records the effective token limit");
    assertEqual(nativeRow.requestedMaxTokens, 128, "the native diagnostic records the requested token limit");
    assertEqual(nativeRow.outputShape, "toolCalls", "the native diagnostic names the tool-only shape");
    assertEqual(nativeRow.toolNames, ["fixture_write"], "the native diagnostic names the returned tool");
    assertEqual(nativeRow.argumentLengths, [JSON.stringify(calls[0].arguments).length], "the native diagnostic measures the arguments");
    assertEqual(nativeRow.inputTokens, native.body.usage.inputTokens, "the native diagnostic input tokens match the answer");
    assertEqual(nativeRow.outputTokens, native.body.usage.outputTokens, "the native diagnostic output tokens match the answer");
    assertEqual(nativeRow.estimated, true, "a vendor answer without usage is marked estimated");
    assertEqual(nativeRow.vendorReported, false, "an estimated answer has no vendor figure");
    assertEqual(nativeRow.finishReason, "stop", "the native diagnostic names the finish reason");
    assert(/^[0-9a-f]{32}$/.test(nativeRow.logRef || ""), "the native diagnostic carries its reservation as logRef");
    const pairedRow = diagnosticRow(nativeRows, "gateway.response", "req-native-next");
    assertEqual(pairedRow.effort, "none", "the paired native call keeps effort none");
    assertEqual(pairedRow.inputTokens, paired.body.usage.inputTokens, "the paired diagnostic input tokens match the answer");
    const legacyRow = diagnosticRow(nativeRows, "gateway.response", "req-native-legacy");
    assertEqual(legacyRow.route, "/v1/gateway/llm/complete", "the legacy diagnostic names its route");
    assertEqual(legacyRow.native, false, "the legacy diagnostic is not native");
    assertEqual(legacyRow.effort, "default", "the legacy route records the configured effort");
    assertEqual(legacyRow.toolNames, ["fixture_write"], "the legacy diagnostic names the returned tool");
    assertEqual(legacyRow.outputShape, "toolCalls", "the legacy diagnostic names the tool-only shape");
    const deepseekRow = diagnosticRow(nativeRows, "gateway.response", "req-cache-deepseek");
    assert(deepseekRow, "the DeepSeek answer is in the diagnostics");
    assertEqual(deepseekRow.cachedInputTokens, Math.floor(deepseekRow.inputTokens / 3), "the native diagnostic keeps the DeepSeek cache hit tokens");
    const noUsageRow = diagnosticRow(nativeRows, "gateway.response", "req-cache-no-usage");
    assert(noUsageRow, "the no-usage answer is in the diagnostics");
    assertEqual(noUsageRow.cachedInputTokens, undefined, "an absent cache report stays unknown, not zero");
    assertEqual(noUsageRow.estimated, true, "a vendor answer without usage is marked estimated");
    const oversized = { ...calls[0], arguments: { path: "logic.ts", content: "x".repeat(65_537) } };
    for (const [key, history] of [
      ["oversized", [{ ...assistant, toolCalls: [...calls, { ...oversized, id: "oversized_call" }] }, result,
        { ...result, toolCallId: "oversized_call" }]],
      ["missing", [assistant]], ["orphan", [result]], ["wrong", [assistant, { ...result, toolCallId: "other" }]],
      ["duplicate", [{ ...assistant, toolCalls: [...calls, ...calls] }, result, result]],
    ]) {
      const bad = await nativeCall(key, history);
      assertEqual(bad.status, 400, "invalid native history refused: " + key);
    }
    const invalidRows = diagnosticsRows();
    const oversizedRow = invalidRows.find((entry) => entry.event === "gateway.error" && entry.requestId === "req-native-oversized");
    assert(oversizedRow, "the oversized input history is in the diagnostics");
    assertEqual(oversizedRow.field, "input.messages[1].toolCalls[1].arguments.content", "the oversized input names the exact contract path");
    assertEqual(oversizedRow.tool, "fixture_write", "the second call in history identifies its tool");
    assertEqual(oversizedRow.actual, 65_537, "the oversized input records its measured length");
    assertEqual(oversizedRow.max, 65_536, "the oversized input records its bound");
    assertEqual(oversizedRow.min, 0, "the oversized input records its minimum");
    assertEqual(oversizedRow.category, "validation", "the oversized input is a validation failure");
    assertEqual(oversizedRow.reasonCode, "request_contract", "the oversized input keeps the request reason");
    assertEqual(oversizedRow.charged, false, "an oversized input charges nothing");
    assertEqual(oversizedRow.logRef, undefined, "an oversized input reserves nothing");
    for (const key of ["missing", "orphan", "wrong", "duplicate"]) {
      const row = invalidRows.find((entry) => entry.event === "gateway.error" && entry.requestId === "req-native-" + key);
      assert(row, "the refused native history is in the diagnostics: " + key);
      assertEqual(row.field, "input.messages", "the conversation error names its field: " + key);
      assertEqual(row.category, "validation", "the conversation error is a validation failure: " + key);
      assertEqual(row.reasonCode, "conversation", "the conversation error keeps its reason: " + key);
      assertEqual(row.charged, false, "a refused conversation charges nothing: " + key);
      assertEqual(row.logRef, undefined, "a refused conversation reserves nothing: " + key);
    }
    const afterInvalid = await request("GET", "/v1/gateway/usage", { headers: liveAuth });
    assert(!afterInvalid.body.entries.some(entry => /^req-native-(missing|orphan|wrong|duplicate|oversized)$/.test(entry.requestId)), "invalid history never reserves usage");
    const requestId = randomUUID();
    const invalidOutput = await request("POST", "/v2/gateway/llm/complete", {
      headers: liveAuth,
      body: {
        ...llmBody, requestId, idempotencyKey: randomUUID(), model: "DeepSeek-Flash",
        input: {
          ...llmBody.input, messages: [{ role: "user", content: "fixture_oversized_response" }],
          tools: [{ name: "fixture_write", parameters: { type: "object" } }],
        },
      },
    });
    assertEqual(invalidOutput.status, 502, "oversized upstream tool argument fails validation");
    assertEqual(invalidOutput.body.tag, "upstream_failed", "an unusable vendor answer is an upstream failure");
    assertEqual(invalidOutput.body.charged, false, "an unusable vendor answer is uncharged");
    assertEqual(invalidOutput.body.retryable, false, "an unusable vendor answer is not retryable");
    assert(/^[0-9a-f]{32}$/.test(invalidOutput.body.logRef || ""), "the failed call returns its reservation as logRef");
    const records = diagnosticsText();
    for (const [label, sentinel] of [
      ["prompt", secretPrompt],
      ["fixture prompt", "fixture_oversized_response"],
      ["tool source", "// source line"],
      ["padded content", "x".repeat(100)],
      ["session token", liveAuth.authorization.slice(7)],
    ]) {
      assert(!records.includes(sentinel), "gateway diagnostics exclude the " + label);
    }
    const diagnostic = diagnosticsRows()
      .find((row) => row.event === "gateway.error" && row.requestId === requestId);
    assert(diagnostic, "the rejected vendor answer is correlated by request ID");
    assertEqual(diagnostic.requestId, requestId, "the diagnostic keeps the exact request ID");
    assertEqual(diagnostic.field, "output.toolCalls[0].arguments.content", "the diagnostic names the exact rejected field");
    assertEqual(diagnostic.tool, "fixture_write", "the failed vendor call identifies its tool");
    assertEqual(diagnostic.actual, 65_537, "the diagnostic records the measured argument length");
    assertEqual(diagnostic.max, 65_536, "the diagnostic records the argument bound");
    assertEqual(diagnostic.min, 0, "the diagnostic records the argument minimum");
    assertEqual(diagnostic.code, "constraint", "the diagnostic keeps the contract code");
    assertEqual(diagnostic.logRef, invalidOutput.body.logRef, "the diagnostic logRef matches the response");
    assertEqual(diagnostic.effort, "none", "the rejected native answer records effort none");
    assertEqual(diagnostic.maxTokens, 128, "the error diagnostic records the effective token limit");
    assertEqual(diagnostic.requestedMaxTokens, 128, "the error diagnostic records the requested token limit");
    assertEqual(diagnostic.configuredMaxOutputTokens, 1024, "the error diagnostic records the configured token limit");
    assertEqual(diagnostic.maxRequestBytes, 131072, "the error diagnostic records the request size limit");
    assertEqual(diagnostic.upstreamTimeoutMs, 5000, "the error diagnostic records the upstream timeout");
    assertEqual(diagnostic.category, "validation", "the rejected answer is a validation failure");
    assertEqual(diagnostic.reasonCode, "result_contract", "the rejected answer keeps its reason");
    assertEqual(diagnostic.status, 502, "the error diagnostic records the status");
    assertEqual(diagnostic.tag, "upstream_failed", "the error diagnostic records the tag");
    assertEqual(diagnostic.charged, false, "the error diagnostic records that nothing was charged");
    assertEqual(diagnostic.retryable, false, "the error diagnostic records that a retry cannot help");
    assert(diagnostic.reservedUnits > 0, "the error diagnostic records the reservation");
    const ttsBody = {
      requestId: "req-tts-e2e-1",
      idempotencyKey: "idem-tts-e2e-1",
      operation: "tts.speak",
      model: "tts",
      input: { _tag: "tts.speak", text: secretTts, voice: "voice-e2e" },
    };
    const tts = await request("POST", "/v1/gateway/tts/speak", { headers: liveAuth, body: ttsBody });
    assertEqual(tts.status, 200, "managed TTS gateway call succeeds");
    assert(tts.body.output?._tag === "tts.speak" && typeof tts.body.output.audioUrl === "string", "gateway returns a TTS audio URL");
    assert(tts.body.usage.characters === secretTts.length && tts.body.usage.estimated === false, "gateway counts TTS characters server-side");
    assert(receivedTts.length === 1 && receivedTts[0].text === secretTts && receivedTts[0].model === "tts", "the gateway forwards TTS text and allowlisted model to the fake vendor");
    const ttsEntries = (await request("GET", "/v1/gateway/usage", { headers: liveAuth })).body.entries.filter((entry) => entry.requestId === ttsBody.requestId);
    assert(["reserve", "settle"].every((kind) => ttsEntries.some((entry) => entry.kind === kind)), "TTS call writes reserve and settle ledger entries");
    const ttsReserve = ttsEntries.find((entry) => entry.kind === "reserve");
    const ttsSettle = ttsEntries.find((entry) => entry.kind === "settle");
    const ttsRefund = ttsEntries.find((entry) => entry.kind === "refund");
    assert(ttsSettle.units === secretTts.length && (ttsRefund ? ttsRefund.units === ttsReserve.units - ttsSettle.units : ttsReserve.units === ttsSettle.units), "TTS settle and refund match the reserved characters");
    const ttsRow = diagnosticRow(diagnosticsRows(), "gateway.response", ttsBody.requestId);
    assert(ttsRow, "the TTS answer is in the diagnostics");
    assertEqual(ttsRow.route, "/v1/gateway/tts/speak", "the TTS diagnostic names its route");
    assertEqual(ttsRow.operation, "tts.speak", "the TTS diagnostic names its operation");
    assertEqual(ttsRow.model, "tts", "the TTS diagnostic names the allowlisted model");
    assertEqual(ttsRow.effort, "default", "the TTS diagnostic records the configured effort");
    assertEqual(ttsRow.maxTokens, undefined, "TTS records no effective token limit");
    assertEqual(ttsRow.requestedMaxTokens, undefined, "TTS records no requested token limit");
    assertEqual(ttsRow.inputTokens, undefined, "TTS records no input tokens");
    assertEqual(ttsRow.outputTokens, undefined, "TTS records no output tokens");
    assertEqual(ttsRow.characters, tts.body.usage.characters, "the diagnostic characters match the answer");
    assertEqual(ttsRow.estimated, false, "the TTS usage is vendor-reported");
    assertEqual(ttsRow.outputTag, "tts.speak", "the TTS diagnostic names the output tag");
    assertEqual(ttsRow.outputShape, "tts", "the TTS diagnostic names the output shape");
    assertEqual(ttsRow.textChars, 0, "TTS records no answer text");
    assertEqual(ttsRow.logRef, ttsReserve.reservationId, "the TTS diagnostic points at its reservation");
    assertEqual(ttsRow.settledUnits, ttsSettle.units, "the TTS diagnostic records the settled characters");

    const manualReserve = await request("POST", "/v1/usage/reserve", { headers: liveAuth, body: { requestId: "req-manual-1", idempotencyKey: "idem-manual-1", operation: "tts.speak", estimatedUnits: 1000 } });
    assertEqual(manualReserve.status, 200, "manual reserve succeeds");
    assert(manualReserve.body.reservedUnits === 1000 && manualReserve.body.reservationId, "reserve holds the worst case units");
    const reservationId = manualReserve.body.reservationId;
    const manualSettle = await request("POST", "/v1/usage/settle", { headers: liveAuth, body: { reservationId, actualUnits: 400, vendorReported: 380 } });
    assertEqual(manualSettle.status, 200, "manual settle succeeds");
    assert(manualSettle.body.kind === "settle" && manualSettle.body.units === 400 && manualSettle.body.vendorReportedUnits === 380, "settle stores actual and vendor-reported units");
    const settleReplay = await request("POST", "/v1/usage/settle", { headers: liveAuth, body: { reservationId, actualUnits: 400, vendorReported: 380 } });
    assertEqual(settleReplay.body.entryId, manualSettle.body.entryId, "settling a reservation is idempotent");
    const manualRefund = await request("POST", "/v1/usage/refund", { headers: liveAuth, body: { reservationId, reason: "shorter call" } });
    assertEqual(manualRefund.status, 200, "manual refund succeeds");
    assert(manualRefund.body.kind === "refund" && manualRefund.body.units === 600, "refund returns the reserved difference");
    const unknownSettle = await request("POST", "/v1/usage/settle", { headers: liveAuth, body: { reservationId: "missing-reservation", actualUnits: 1 } });
    assertEqual(unknownSettle.status, 404, "settling an unknown reservation is refused");

    const badModel = await request("POST", "/v1/gateway", { headers: liveAuth, body: { ...llmBody, idempotencyKey: "idem-bad-model", model: "not-allowed" } });
    assert(badModel.status === 403 && badModel.body.tag === "model_not_allowed", "model allowlist rejects an unknown model");
    const noAuth = await request("POST", "/v1/gateway", { body: { ...llmBody, idempotencyKey: "idem-no-auth" } });
    assert(noAuth.status === 401 && noAuth.body.tag === "unauthorized", "gateway requires a session");
    const failedCall = await request("POST", "/v1/gateway", { headers: liveAuth, body: { ...llmBody, idempotencyKey: "idem-fail-1", requestId: "req-fail-1", model: "fake-llm-fail" } });
    assertEqual(failedCall.status, 502, "a vendor failure answers as a bad gateway");
    assertEqual(failedCall.body.tag, "upstream_failed", "a vendor failure keeps the upstream tag");
    assertEqual(failedCall.body.charged, false, "upstream failure is reported uncharged");
    assertEqual(failedCall.body.retryable, true, "a vendor server error is retryable");
    assert(/^[0-9a-f]{32}$/.test(failedCall.body.logRef || ""), "a vendor failure returns its reservation as logRef");
    const failEntries = (await request("GET", "/v1/gateway/usage", { headers: liveAuth })).body.entries.filter((entry) => entry.requestId === "req-fail-1");
    assert(failEntries.some((entry) => entry.kind === "settle" && entry.units === 0), "a failed call settles at zero units");
    const failReserve = failEntries.find((entry) => entry.kind === "reserve");
    assertEqual(failEntries.find((entry) => entry.kind === "refund").units, failReserve.units, "a failed call refunds the whole reservation");
    const failRow = diagnosticsRows()
      .find((row) => row.event === "gateway.error" && row.requestId === "req-fail-1");
    assert(failRow, "the vendor failure is in the diagnostics");
    assertEqual(failRow.requestId, "req-fail-1", "the failure diagnostic keeps the exact request ID");
    assertEqual(failRow.model, "fake-llm-fail", "the failure diagnostic names the model");
    assertEqual(failRow.effort, "default", "the failure diagnostic records the configured effort");
    assertEqual(failRow.maxTokens, 128, "the failure diagnostic records the effective token limit");
    assertEqual(failRow.category, "transport", "the vendor failure is a transport failure");
    assertEqual(failRow.reasonCode, "vendor_rejected", "the vendor failure keeps its reason");
    assertEqual(failRow.upstreamStatus, 500, "the failure diagnostic records the vendor status");
    assertEqual(failRow.status, 502, "the failure diagnostic records the gateway status");
    assertEqual(failRow.tag, "upstream_failed", "the failure diagnostic records the tag");
    assertEqual(failRow.retryable, true, "the failure diagnostic records retryability");
    assertEqual(failRow.charged, false, "the failure diagnostic records that nothing was charged");
    assertEqual(failRow.logRef, failedCall.body.logRef, "the failure diagnostic logRef matches the response");
    assertEqual(failRow.logRef, failReserve.reservationId, "the failure logRef is the ledger reservation");

    const capsZero = await request("POST", "/test/usage/caps", { headers: { "x-test-key": "e2e-control-key" }, body: { accountId, spendLimitCents: 0 } });
    assertEqual(capsZero.status, 200, "test caps route sets the spend cap");
    const overQuota = await request("POST", "/v1/gateway", { headers: liveAuth, body: { ...llmBody, idempotencyKey: "idem-over-quota", requestId: "req-over-quota" } });
    assert(overQuota.status === 402 && overQuota.body.tag === "quota_exceeded" && overQuota.body.charged === false, "spend cap refuses the call as quota exceeded");
    assertEqual(overQuota.body.logRef, undefined, "a quota refusal carries no reservation");
    await request("POST", "/test/usage/caps", { headers: { "x-test-key": "e2e-control-key" }, body: { accountId, spendLimitCents: 1000 } });
    await request("POST", "/test/usage/caps", { headers: { "x-test-key": "e2e-control-key" }, body: { accountId, requestLimitPerMinute: 1 } });
    const rateOne = await request("POST", "/v1/gateway", { headers: liveAuth, body: { ...llmBody, idempotencyKey: "idem-rate-1", requestId: "req-rate-1" } });
    assertEqual(rateOne.status, 200, "first call inside the rate window succeeds");
    const rateTwo = await request("POST", "/v1/gateway", { headers: liveAuth, body: { ...llmBody, idempotencyKey: "idem-rate-2", requestId: "req-rate-2" } });
    assert(rateTwo.status === 429 && rateTwo.body.tag === "rate_limited", "request cap refuses the second call in the window");
    assertEqual(rateTwo.body.retryable, true, "a rate limit is retryable");
    assertEqual(rateTwo.body.logRef, undefined, "a rate limit carries no reservation");
    await request("POST", "/test/usage/caps", { headers: { "x-test-key": "e2e-control-key" }, body: { accountId, requestLimitPerMinute: 60 } });
    const noTestKey = await request("POST", "/test/kill-switch", { body: { enabled: true } });
    assertEqual(noTestKey.status, 401, "test control surface requires the test key");
    const kill = await request("POST", "/test/kill-switch", { headers: { "x-test-key": "e2e-control-key" }, body: { enabled: true } });
    assert(kill.status === 200 && kill.body.killSwitch === true, "kill switch turns on");
    const killed = await request("POST", "/v1/gateway", { headers: liveAuth, body: { ...llmBody, idempotencyKey: "idem-killed", requestId: "req-killed" } });
    assert(killed.status === 503 && killed.body.tag === "kill_switch" && killed.body.charged === false, "kill switch refuses gateway calls");
    assertEqual((await request("GET", "/healthz")).body.killSwitch, true, "healthz shows the kill switch state");
    await request("POST", "/test/kill-switch", { headers: { "x-test-key": "e2e-control-key" }, body: { enabled: false } });
    assertEqual((await request("GET", "/healthz")).body.killSwitch, false, "kill switch turns off");
    const quota = await request("GET", "/v1/quota", { headers: liveAuth });
    assertEqual(quota.status, 200, "quota route answers");
    assertEqual(quota.body.killSwitch, false, "quota reports the kill switch off");
    assertEqual(quota.body.spendLimitCents, 1000, "quota reports the spend cap");
    assert(quota.body.spendUsedCents > 0, "quota reports the settled spend");
    assertEqual(quota.body.concurrencyLimit, 2, "quota reports the configured concurrency limit");
    assertEqual(quota.body.requestLimitPerMinute, 60, "quota reports the restored request limit");
    const controlRows = diagnosticsRows();
    const quotaRow = controlRows.find((row) => row.event === "gateway.error" && row.requestId === "req-over-quota");
    assert(quotaRow, "the quota refusal is in the diagnostics");
    assertEqual(quotaRow.category, "quota", "the quota refusal is a quota failure");
    assertEqual(quotaRow.reasonCode, "spend_limit", "the quota refusal keeps its reason");
    assertEqual(quotaRow.tag, "quota_exceeded", "the quota refusal keeps the quota tag");
    assertEqual(quotaRow.status, 402, "the quota refusal records the status");
    assertEqual(quotaRow.charged, false, "the quota refusal records that nothing was charged");
    assertEqual(quotaRow.logRef, undefined, "the quota refusal reserves nothing");
    assertEqual(quotaRow.effort, "default", "the quota refusal records the configured effort");
    const rateRow = controlRows.find((row) => row.event === "gateway.error" && row.requestId === "req-rate-2");
    assert(rateRow, "the rate limit is in the diagnostics");
    assertEqual(rateRow.category, "rate_limit", "the rate limit is a rate failure");
    assertEqual(rateRow.reasonCode, "request_limit_per_minute", "the rate limit keeps its reason");
    assertEqual(rateRow.tag, "rate_limited", "the rate limit keeps the rate tag");
    assertEqual(rateRow.retryable, true, "the rate limit records retryability");
    assertEqual(rateRow.charged, false, "the rate limit records that nothing was charged");
    assertEqual(rateRow.logRef, undefined, "the rate limit reserves nothing");
    const killRow = controlRows.find((row) => row.event === "gateway.error" && row.reasonCode === "paused");
    assert(killRow, "the kill switch refusal is in the diagnostics");
    assertEqual(killRow.category, "kill_switch", "the kill switch refusal is a kill switch failure");
    assertEqual(killRow.requestId, undefined, "a paused gateway rejects before reading a request ID");
    const authRow = controlRows.find((row) => row.event === "gateway.error" && row.reasonCode === "unauthorized");
    assert(authRow, "the anonymous refusal is in the diagnostics");
    assertEqual(authRow.category, "auth", "the anonymous refusal is an auth failure");
    assertEqual(authRow.requestId, undefined, "an anonymous refusal has no request ID");
    const modelRow = controlRows.find((row) => row.event === "gateway.error" && row.reasonCode === "model_not_allowed");
    assert(modelRow, "the model refusal is in the diagnostics");
    assertEqual(modelRow.category, "model", "the model refusal is a model failure");
    assertEqual(modelRow.requestId, llmBody.requestId, "the model refusal keeps the request ID");

    const logs = server.stderr();
    assert(!logs.includes(secretPrompt) && !logs.includes(secretTts), "no prompt or TTS text reaches the server logs");
    assert(!logs.includes(live.token.sessionToken) && !logs.includes(live.token.refreshToken), "no session or refresh token reaches the server logs");
    assert(!JSON.stringify(ledger.body).includes(secretPrompt) && !JSON.stringify(ledger.body).includes(secretTts), "usage ledger responses carry no content");
    const dbHits = scanTreeFor(postgres.dataDir, Buffer.from(secretPrompt)).concat(scanTreeFor(postgres.dataDir, Buffer.from(secretTts)));
    assertEqual(dbHits.length, 0, "no prompt or TTS content is persisted in Postgres files");
    const replayLedger = (await request("GET", "/v1/gateway/usage", { headers: liveAuth })).body.entries;
    assert(replayLedger.length > ledgerCountAfterReplay, "later calls add ledger entries");

    const library = await request("GET", "/v1/library");
    assertEqual(library.status, 200, "library index answers");
    assert(Array.isArray(library.body.items) && library.body.items.length > 0, "library index lists curated artifacts");
    const item = library.body.items[0];
    const artifact = await fetch(item.artifact.url.startsWith("http") ? item.artifact.url : base + item.artifact.url);
    assertEqual(artifact.status, 200, "library artifact downloads");
    const artifactBytes = Buffer.from(await artifact.arrayBuffer());
    assertEqual(artifactBytes.length, item.artifact.sizeBytes, "artifact size matches the index");
    assertEqual(sha256Hex(artifactBytes), item.artifact.digest, "artifact digest matches the index");
    assert(verify(null, artifactBytes, pubKey, Buffer.from(item.artifact.signature, "hex")), "artifact Ed25519 signature verifies in Node");

    const updateCheck = await request("POST", "/v1/updates/check", { body: { currentSequence: 0, platform: "linux", arch: "x64" } });
    assert(updateCheck.status === 200 && updateCheck.body.sequence >= 1 && Array.isArray(updateCheck.body.artifacts), "updates check returns a signed manifest");
    const verifyManifest = (manifest) => {
      const { signature, ...payload } = manifest;
      assert(/^[0-9a-f]{128}$/.test(signature), "manifest signature is an Ed25519 hex signature");
      return verify(null, Buffer.from(canonicalJson(payload), "utf8"), pubKey, Buffer.from(signature, "hex"));
    };
    assert(verifyManifest(updateCheck.body), "update manifest Ed25519 signature verifies over canonical JSON");
    const currentManifest = await request("GET", "/v1/updates/stable/manifest?currentSequence=" + updateCheck.body.sequence);
    assertEqual(currentManifest.status, 204, "a current client gets 204 for the update manifest");
    const published = await request("POST", "/test/updates/stable/releases", { headers: { "x-test-key": "e2e-control-key" }, body: { releaseId: "e2e-release-" + randomBytes(4).toString("hex") } });
    assertEqual(published.status, 201, "test mode publishes a release");
    assert(published.body.sequence === updateCheck.body.sequence + 1 && verifyManifest(published.body), "published release increments the sequence and verifies");
    const rollback = await request("POST", "/test/updates/stable/releases", { headers: { "x-test-key": "e2e-control-key" }, body: { releaseId: "e2e-older-" + randomBytes(4).toString("hex"), publishedAtMs: 1 } });
    assertEqual(rollback.status, 409, "an older release rollback is refused");
    const noControlUpdate = await request("POST", "/test/updates/stable/releases", { body: { releaseId: "e2e-no-key" } });
    assertEqual(noControlUpdate.status, 401, "publishing test releases needs the test key");

    const checkout = await request("POST", "/v1/billing/checkout", { headers: liveAuth, body: { planId: "pro", returnUrl: "http://127.0.0.1:53682/return" } });
    assertEqual(checkout.status, 200, "fake Stripe checkout starts");
    assert(checkout.body.url.startsWith(base) && checkout.body.sessionId.startsWith("cs_test_"), "checkout returns the fake Stripe session URL and id");
    const checkoutPage = await fetch(checkout.body.url);
    assertEqual(checkoutPage.status, 200, "checkout page loads");
    assert((await checkoutPage.text()).includes("Fake Stripe"), "checkout page is the fake billing page");

    const event = {
      id: "evt_e2e_checkout_" + randomBytes(4).toString("hex"),
      type: "checkout.session.completed",
      created: new Date().toISOString(),
      livemode: false,
      data: { object: { client_reference_id: accountId, customer: "cus_e2e_1" } },
    };
    const rawEvent = Buffer.from(JSON.stringify(event));
    const timestamp = Math.floor(Date.now() / 1000);
    const secret = "whsec_test_goofs_factory";
    const sign = (body, key, ts) => createHmac("sha256", key).update(Buffer.concat([Buffer.from(ts + "."), body])).digest("hex");
    const forged = await fetch(base + "/v1/billing/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": "t=" + timestamp + ",v1=" + "00".repeat(32) },
      body: rawEvent,
    });
    assertEqual(forged.status, 400, "a forged Stripe webhook is rejected");
    const wrongSecret = await fetch(base + "/v1/billing/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": "t=" + timestamp + ",v1=" + sign(rawEvent, "whsec_wrong", timestamp) },
      body: rawEvent,
    });
    assertEqual(wrongSecret.status, 400, "a webhook signed with the wrong secret is rejected");
    const validHeader = "t=" + timestamp + ",v1=" + sign(rawEvent, secret, timestamp);
    const webhook = await request("POST", "/v1/billing/webhook", { headers: { "content-type": "application/json", "stripe-signature": validHeader }, rawBody: rawEvent });
    assert(webhook.status === 200 && webhook.body.received === true, "a valid signed webhook is accepted");
    const webhookAgain = await request("POST", "/v1/billing/webhook", { headers: { "content-type": "application/json", "stripe-signature": validHeader }, rawBody: rawEvent });
    assert(webhookAgain.status === 200 && webhookAgain.body.received === true, "a repeated webhook is accepted idempotently");
    const portal = await request("POST", "/v1/billing/portal", { headers: liveAuth, body: { returnUrl: "http://127.0.0.1:53682/return" } });
    assertEqual(portal.status, 200, "fake Stripe portal starts for the account with a customer");
    assert(portal.body.url.startsWith(base) && portal.body.sessionId.startsWith("bps_test_"), "portal returns the fake portal session URL and id");
    const portalPage = await fetch(portal.body.url);
    assertEqual(portalPage.status, 200, "portal page loads");
    assert((await portalPage.text()).includes("Fake Stripe"), "portal page is the fake billing page");
    const subscription = await request("GET", "/v1/billing/subscription", { headers: liveAuth });
    assertEqual(subscription.status, 200, "subscription route answers");
    assert(subscription.body.plan === "pro" && subscription.body.status === "active", "test account subscription stays active");

    const expiring = await authorize("state-expire");
    const expired = await request("POST", "/test/auth/sessions/expire", { headers: { "x-test-key": "e2e-control-key" } });
    assertEqual(expired.status, 200, "test mode expires sessions and purges them");
    const expiredSession = await request("GET", "/v1/auth/session", { headers: { authorization: "Bearer " + expiring.token.sessionToken } });
    assertEqual(expiredSession.status, 401, "an expired session token is refused");
    const recovered = await request("POST", "/v1/auth/refresh", { body: { refreshToken: expiring.token.refreshToken } });
    assertEqual(recovered.status, 200, "an expired session refreshes while its refresh token is live");
    const recoveredSession = await request("GET", "/v1/auth/session", { headers: { authorization: "Bearer " + recovered.body.sessionToken } });
    assertEqual(recoveredSession.status, 200, "the refreshed session token answers after purge");

    await waitFor(() => server.proc.exitCode === null, { timeout: 1000, label: "server still running" });
    await server.stop();
    server = await startServer({
      databaseUrl: postgres.url(databaseName), signingKeyHex: seedHex, createDatabase: false,
      env: {
        LLM_PROVIDER: "opencode-go", OPENCODE_GO_KEY_FILE: "/unused/in/test-mode",
        LLM_API_KEY: "unrelated-provider", LLM_MODEL: "fake-llm-fail", LLM_REASONING_EFFORT: "high",
        TTS_BASE_URL: "http://127.0.0.1:" + ttsVendorPort,
      },
    });
    base = server.base;
    const go = (await authorize("state-go")).token;
    const conversation = "agent-session-42";
    const goHeaders = { authorization: "Bearer " + go.sessionToken, "x-goofs-conversation": conversation };
    const tag = createHash("sha256").update(go.accountId + "\n" + conversation).digest("hex");
    const goCall = (key, history) => nativeCall(key, history, "/v2/gateway/llm/complete", goHeaders, [{ role: "user", content: tag }]);
    const goFirst = await goCall("go-first", []);
    assertEqual(goFirst.status, 200, "Go overrides the default provider and sends an account-scoped conversation tag");
    assertEqual(goFirst.body.output.toolCalls, calls, "Go preserves native calls");
    const goNext = await goCall("go-next", [assistant, result]);
    assertEqual(goNext.body.output.text, "paired", "Go keeps the conversation across tool turns");
    const speech = await request("POST", "/v1/gateway/tts/speak", {
      headers: goHeaders, body: { ...ttsBody, requestId: "req-go-tts", idempotencyKey: "idem-go-tts" },
    });
    assertEqual(speech.status, 200, "Go leaves speech routing independent");
  } finally {
    if (server) await server.stop();
    postgres.stop();
    await new Promise((resolve) => ttsVendor.close(resolve));
  }
}
