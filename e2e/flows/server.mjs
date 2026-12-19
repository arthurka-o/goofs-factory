import { createHash, createHmac, createPrivateKey, createPublicKey, randomBytes, verify } from "node:crypto";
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
      env: { TTS_BASE_URL: "http://127.0.0.1:" + ttsVendorPort },
    });
    const base = server.base;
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
    const ledgerCountAfterReplay = ledger.body.entries.length;

    const nativeCall = (key, history, path = "/v2/gateway/llm/complete") => request("POST", path, {
      headers: liveAuth,
      body: {
        ...llmBody, requestId: "req-native-" + key, idempotencyKey: "idem-native-" + key,
        input: {
          ...llmBody.input, messages: [...llmBody.input.messages, ...history],
          tools: [{ name: "fixture_list", parameters: { type: "object", properties: { path: { type: "string" } } } }],
        },
      },
    });
    const native = await nativeCall("first", []);
    assertEqual(native.status, 200, "native route accepts a tool-only response");
    const calls = native.body.output.toolCalls;
    assertEqual(calls, [{ id: "fixture_call", name: "fixture_list", arguments: { path: "." } }], "managed tool ID and arguments survive");
    const assistant = { role: "assistant", content: "", toolCalls: calls };
    const result = { role: "tool", content: "listed", toolCallId: calls[0].id };
    const paired = await nativeCall("next", [assistant, result]);
    assert(paired.status === 200 && paired.body.output.text === "paired", "upstream saw exact paired native messages");
    assert(paired.body.usage.estimated && paired.body.usage.inputTokens > native.body.usage.inputTokens, "fallback usage includes history");
    const legacy = await nativeCall("legacy", [], "/v1/gateway/llm/complete");
    assert(legacy.status === 200 && !("id" in legacy.body.output.toolCalls[0]), "legacy responses preserve their strict schema");
    for (const [key, history] of [
      ["missing", [assistant]], ["orphan", [result]], ["wrong", [assistant, { ...result, toolCallId: "other" }]],
      ["duplicate", [{ ...assistant, toolCalls: [...calls, ...calls] }, result, result]],
    ]) {
      const bad = await nativeCall(key, history);
      assertEqual(bad.status, 400, "invalid native history refused: " + key);
    }
    const afterInvalid = await request("GET", "/v1/gateway/usage", { headers: liveAuth });
    assert(!afterInvalid.body.entries.some(entry => /^req-native-(missing|orphan|wrong|duplicate)$/.test(entry.requestId)), "invalid history never reserves usage");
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
    assert(failedCall.status >= 500 && failedCall.body.charged === false, "upstream failure is reported uncharged");
    const failEntries = (await request("GET", "/v1/gateway/usage", { headers: liveAuth })).body.entries.filter((entry) => entry.requestId === "req-fail-1");
    assert(failEntries.some((entry) => entry.kind === "settle" && entry.units === 0), "a failed call settles at zero units");

    const capsZero = await request("POST", "/test/usage/caps", { headers: { "x-test-key": "e2e-control-key" }, body: { accountId, spendLimitCents: 0 } });
    assertEqual(capsZero.status, 200, "test caps route sets the spend cap");
    const overQuota = await request("POST", "/v1/gateway", { headers: liveAuth, body: { ...llmBody, idempotencyKey: "idem-over-quota", requestId: "req-over-quota" } });
    assert(overQuota.status === 402 && overQuota.body.tag === "quota_exceeded" && overQuota.body.charged === false, "spend cap refuses the call as quota exceeded");
    await request("POST", "/test/usage/caps", { headers: { "x-test-key": "e2e-control-key" }, body: { accountId, spendLimitCents: 1000 } });
    await request("POST", "/test/usage/caps", { headers: { "x-test-key": "e2e-control-key" }, body: { accountId, requestLimitPerMinute: 1 } });
    const rateOne = await request("POST", "/v1/gateway", { headers: liveAuth, body: { ...llmBody, idempotencyKey: "idem-rate-1", requestId: "req-rate-1" } });
    assertEqual(rateOne.status, 200, "first call inside the rate window succeeds");
    const rateTwo = await request("POST", "/v1/gateway", { headers: liveAuth, body: { ...llmBody, idempotencyKey: "idem-rate-2", requestId: "req-rate-2" } });
    assert(rateTwo.status === 429 && rateTwo.body.tag === "rate_limited", "request cap refuses the second call in the window");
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
    assert(quota.status === 200 && quota.body.killSwitch === false && quota.body.spendLimitCents === 1000, "quota route reports caps and kill switch");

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
  } finally {
    if (server) await server.stop();
    postgres.stop();
    await new Promise((resolve) => ttsVendor.close(resolve));
  }
}
