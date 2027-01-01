import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { FIXED_LOGIC, TWO_CHAT_TEST } from "./creation-flow.mjs";
import { assert, assertEqual, expectRpcError, freePort, readJson, sha256Hex, waitFor } from "../lib/util.mjs";

const b64url = (buffer) => buffer.toString("base64url");

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return "{" + keys.map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export default async function run() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicHex = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
  const signHex = (bytes) => sign(null, Buffer.from(bytes), privateKey).toString("hex");

  const port = await freePort();
  const base = "http://127.0.0.1:" + port;
  const codes = new Map();
  const sessions = new Map();
  const refreshTokens = new Map();
  const gatewayCalls = [];
  const retryIds = [];
  let rejectNextRefresh = false;
  const updateChecks = [];
  let libraryBytes = null;
  let librarySignature = null;
  let updateConfig = { sequence: 1, releaseId: "0.2.0", content: "goofs-factory update artifact v1\n", publishedAtMs: null };

  const account = {
    accountId: "acct-e2e",
    email: "e2e@goofs.local",
    plan: "pro",
    subscriptionStatus: "active",
    expiresAtMs: Date.now() + 60 * 60 * 1000,
  };
  const currentSession = (req) => {
    const header = req.headers.authorization || "";
    if (!header.startsWith("Bearer ")) return null;
    return sessions.get(header.slice(7)) || null;
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const body = await readBody(req);
    if (req.method === "GET" && url.pathname === "/v1/auth/authorize") {
      const redirectUri = url.searchParams.get("redirectUri") || "";
      const challenge = url.searchParams.get("codeChallenge") || "";
      const state = url.searchParams.get("state") || "";
      const method = url.searchParams.get("codeChallengeMethod");
      if (!redirectUri.startsWith("http://localhost:") && !redirectUri.startsWith("http://127.0.0.1:")) {
        return sendJson(res, 400, { tag: "invalid_request", message: "redirect must be loopback" });
      }
      if (method !== "S256" || challenge.length !== 43) {
        return sendJson(res, 400, { tag: "invalid_request", message: "pkce challenge is invalid" });
      }
      const authorizationUrl = base + "/auth/authorize?" + new URLSearchParams({ redirectUri, codeChallenge: challenge, state }).toString();
      return sendJson(res, 200, { authorizationUrl, state, codeChallenge: challenge });
    }
    if (req.method === "GET" && url.pathname === "/auth/authorize") {
      const redirectUri = url.searchParams.get("redirectUri");
      const challenge = url.searchParams.get("codeChallenge");
      const state = url.searchParams.get("state") || "";
      const code = randomBytes(24).toString("hex");
      codes.set(code, { challenge, redirectUri });
      const location = redirectUri + "?" + new URLSearchParams({ code, state }).toString();
      res.writeHead(302, { location });
      res.end();
      return;
    }
    if (req.method === "POST" && url.pathname === "/v1/auth/token") {
      const payload = JSON.parse(body.toString("utf8") || "{}");
      const stored = codes.get(payload.code);
      codes.delete(payload.code);
      if (!stored) return sendJson(res, 401, { tag: "unauthorized", message: "unknown code" });
      if (stored.redirectUri !== payload.redirectUri) return sendJson(res, 401, { tag: "unauthorized", message: "redirect mismatch" });
      const verifier = typeof payload.codeVerifier === "string" ? payload.codeVerifier : "";
      const challenge = b64url(createHash("sha256").update(verifier).digest());
      if (challenge !== stored.challenge) return sendJson(res, 401, { tag: "unauthorized", message: "pkce mismatch" });
      const sessionToken = randomBytes(32).toString("hex");
      const refreshToken = randomBytes(32).toString("hex");
      sessions.set(sessionToken, account);
      refreshTokens.set(refreshToken, sessionToken);
      return sendJson(res, 200, {
        accountId: account.accountId,
        sessionToken,
        refreshToken,
        expiresAtMs: account.expiresAtMs,
      });
    }
    if (req.method === "GET" && url.pathname === "/v1/auth/session") {
      const session = currentSession(req);
      if (!session) return sendJson(res, 401, { tag: "unauthorized", message: "no session" });
      return sendJson(res, 200, session);
    }
    if (req.method === "POST" && url.pathname === "/v1/auth/refresh") {
      if (rejectNextRefresh) {
        rejectNextRefresh = false;
        return sendJson(res, 503, { message: "private-refresh-failure" });
      }
      const payload = JSON.parse(body.toString("utf8") || "{}");
      const token = payload.refreshToken;
      const oldSession = refreshTokens.get(token);
      if (!oldSession) return sendJson(res, 401, { tag: "unauthorized", message: "unknown refresh token" });
      refreshTokens.delete(token);
      sessions.delete(oldSession);
      const sessionToken = randomBytes(32).toString("hex");
      const refreshToken = randomBytes(32).toString("hex");
      sessions.set(sessionToken, account);
      refreshTokens.set(refreshToken, sessionToken);
      return sendJson(res, 200, {
        accountId: account.accountId,
        sessionToken,
        refreshToken,
        expiresAtMs: Date.now() + 60 * 60 * 1000,
      });
    }
    if (req.method === "POST" && url.pathname === "/v1/auth/logout") {
      const header = req.headers.authorization || "";
      if (header.startsWith("Bearer ")) {
        const token = header.slice(7);
        sessions.delete(token);
        for (const [refresh, sessionToken] of refreshTokens) {
          if (sessionToken === token) refreshTokens.delete(refresh);
        }
      }
      return sendJson(res, 200, { revoked: true });
    }
    if (req.method === "POST" && (url.pathname === "/v1/gateway/llm/complete" || url.pathname === "/v2/gateway/llm/complete")) {
      const session = currentSession(req);
      if (!session) return sendJson(res, 401, { tag: "unauthorized", message: "no session" });
      const payload = JSON.parse(body.toString("utf8") || "{}");
      gatewayCalls.push({ path: url.pathname, payload, authorization: req.headers.authorization });
      const messages = payload.input?.messages || [];
      const text = messages.map((message) => typeof message.content === "string" ? message.content : "").join("\n");
      if (text.includes("reject refresh during completion")) {
        rejectNextRefresh = true;
        return sendJson(res, 401, { tag: "unauthorized", message: "rotate", retryable: false, charged: false });
      }
      if (text.includes("rotate during completion")) {
        retryIds.push(payload.requestId);
        if (retryIds.length === 1) {
          return sendJson(res, 401, { tag: "unauthorized", message: "rotate", retryable: false, charged: false });
        }
      }
      if (text.includes("managed gateway failure")) {
        return sendJson(res, 502, { tag: "upstream_failed", message: "synthetic managed failure", retryable: false, charged: false });
      }
      if (url.pathname === "/v2/gateway/llm/complete" && text.includes("use managed native tool")) {
        const assistant = messages.find((message) => message.role === "assistant" && Array.isArray(message.toolCalls));
        if (!assistant) {
          return sendJson(res, 200, {
            requestId: payload.requestId,
            output: {
              _tag: "llm.complete",
              text: "",
              toolCalls: [{ id: "managed_call_1", name: "list_files", arguments: {} }],
            },
            usage: { inputTokens: 12, outputTokens: 4, estimated: false },
            finishReason: "stop",
          });
        }
        const result = messages.find((message) => message.role === "tool" && message.toolCallId === "managed_call_1");
        const paired = assistant.toolCalls.length === 1 &&
          assistant.toolCalls[0].name === "list_files" &&
          result && String(result.content).includes('"ok":true');
        if (!paired) return sendJson(res, 400, { tag: "invalid_request", message: "native tool continuation mismatch" });
        return sendJson(res, 200, {
          requestId: payload.requestId,
          output: { _tag: "llm.complete", text: "managed paired reply" },
          usage: { inputTokens: 15, outputTokens: 5, estimated: false },
          finishReason: "stop",
        });
      }
      if (url.pathname === "/v2/gateway/llm/complete" && text.includes("Raise the score when chat messages arrive.")) {
        const fixture = {
          input: { kind: "chat", value: "", quote: "chat messages" },
          name: "Managed Gateway Goof",
          viewerOverlay: false,
          items: [{ text: "When a viewer chats, the goof raises its score by one.", outward: false }],
        };
        return sendJson(res, 200, {
          requestId: payload.requestId,
          output: { _tag: "llm.complete", text: JSON.stringify(fixture) },
          usage: { inputTokens: 12, outputTokens: 4, estimated: true },
          finishReason: "stop",
        });
      }
      if (text.includes("When a viewer chats, the goof raises its score by one.")) {
        const creator = payload.input.tools?.some(tool => tool.name === "edit_file");
        const done = messages.some(message => message.toolCallId === "repair");
        const calls = done ? [{ id: "finish", name: "finish", arguments: { summary: "Counted each chat." } }] : [
          { id: "first", name: "write_file", arguments: { path: "logic.ts", content: FIXED_LOGIC.replace("+ 1", "+ 2") } },
          { id: "repair", name: "edit", arguments: { file_path: "logic.ts", old_string: "+ 2", new_string: "+ 1" } },
        ];
        return sendJson(res, 200, {
          requestId: payload.requestId,
          output: creator ? { _tag: "llm.complete", text: "", toolCalls: calls } : { _tag: "llm.complete", text: TWO_CHAT_TEST },
          usage: { inputTokens: 25, outputTokens: 15, estimated: false },
          finishReason: "stop",
        });
      }
      return sendJson(res, 200, {
        requestId: payload.requestId,
        output: { _tag: "llm.complete", text: "managed reply" },
        usage: { inputTokens: 12, outputTokens: 4, estimated: false },
        finishReason: "stop",
      });
    }
    if (req.method === "POST" && url.pathname === "/v1/gateway/tts/speak") {
      const session = currentSession(req);
      if (!session) return sendJson(res, 401, { tag: "unauthorized", message: "no session" });
      const payload = JSON.parse(body.toString("utf8") || "{}");
      gatewayCalls.push({ path: url.pathname, payload, authorization: req.headers.authorization });
      const text = payload.input?._tag === "tts.speak" ? payload.input.text : "";
      return sendJson(res, 200, {
        requestId: payload.requestId,
        output: { _tag: "tts.speak", audioUrl: base + "/audio/tts", durationMs: 120 },
        usage: { characters: text.length, estimated: false },
        finishReason: "stop",
      });
    }
    if (req.method === "GET" && url.pathname === "/audio/tts") {
      res.writeHead(200, { "content-type": "audio/mpeg" });
      res.end(Buffer.from("managed-audio-bytes"));
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/library") {
      const items = [];
      if (libraryBytes && librarySignature) {
        const digest = sha256Hex(libraryBytes);
        items.push({
          goofId: "chat-chaos-meter",
          name: "Chat Chaos Meter",
          description: "curated fixture",
          curatedVersion: "1.0.1",
          artifact: {
            url: base + "/v1/library/artifact/" + digest,
            digest,
            signature: librarySignature,
            sizeBytes: libraryBytes.length,
            mediaType: "application/vnd.goofs.goof+zip",
          },
          integrations: ["twitch"],
          permissionsSummary: [],
          extensionDependencies: [],
        });
      }
      return sendJson(res, 200, { releaseId: "rel-e2e", items });
    }
    if (req.method === "GET" && url.pathname.startsWith("/v1/library/artifact/")) {
      if (!libraryBytes) return sendJson(res, 404, { tag: "not_found", message: "missing" });
      res.writeHead(200, { "content-type": "application/vnd.goofs.goof+zip" });
      res.end(libraryBytes);
      return;
    }
    if (req.method === "POST" && url.pathname === "/v1/updates/check") {
      const payload = JSON.parse(body.toString("utf8") || "{}");
      updateChecks.push(payload);
      const updateBytes = Buffer.from(updateConfig.content);
      const digest = sha256Hex(updateBytes);
      if (updateConfig.publishedAtMs === null) updateConfig.publishedAtMs = Date.now();
      const manifest = {
        sequence: updateConfig.sequence,
        releaseId: updateConfig.releaseId,
        channel: payload.channel || "stable",
        publishedAtMs: updateConfig.publishedAtMs,
        artifacts: [{
          platform: payload.platform,
          arch: payload.arch,
          url: base + "/updates/artifact",
          digest,
          signature: signHex(updateBytes),
          sizeBytes: updateBytes.length,
        }],
      };
      manifest.signature = signHex(canonicalJson(manifest));
      return sendJson(res, 200, manifest);
    }
    if (req.method === "GET" && url.pathname === "/updates/artifact") {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(Buffer.from(updateConfig.content));
      return;
    }
    if (req.method === "POST" && url.pathname === "/test/update-config") {
      const payload = JSON.parse(body.toString("utf8") || "{}");
      updateConfig = {
        sequence: payload.sequence ?? updateConfig.sequence,
        releaseId: payload.releaseId ?? updateConfig.releaseId,
        content: payload.content ?? updateConfig.content,
        publishedAtMs: payload.publishedAtMs === undefined ? updateConfig.publishedAtMs : payload.publishedAtMs,
      };
      return sendJson(res, 200, updateConfig);
    }
    if (req.method === "POST" && url.pathname === "/test/expire-session") {
      sessions.clear();
      return sendJson(res, 200, { expired: true });
    }
    if (req.method === "POST" && url.pathname === "/test/expire-refresh") {
      sessions.clear();
      refreshTokens.clear();
      return sendJson(res, 200, { expired: true });
    }
    return sendJson(res, 404, { tag: "not_found", message: "unknown route" });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const profile = mkdtempSync(join(tmpdir(), "goofs-desktop-server-"));
  const workspace = join(profile, "workspace");
  const diagnostics = join(profile, "diagnostics");
  const day = Math.floor(Date.now() / 86_400_000);
  mkdirSync(diagnostics);
  const expired = [`events-${day - 3}.jsonl`, `content-${day - 1}.jsonl`];
  for (const name of [...expired, "unrelated.jsonl"]) writeFileSync(join(diagnostics, name), "old");
  const desktop = await startDesktop({
    testMode: false,
    port: await freePort(),
    profile,
    env: {
      GOOFS_SERVER_URL: base,
      GOOFS_DIAGNOSTICS: "1",
      GOOFS_DIAGNOSTIC_CONTENT: "",
      GOOFS_LIBRARY_PUBKEY: publicHex,
      GOOFS_UPDATE_PUBKEY: publicHex,
      GOOFS_FILE_SECRETS: "1",
      GOOFS_WORKSPACE: workspace,
      GOOFS_TEST_LLM_ROUTES: "",
      GOOFS_TEST_LLM_BASE_URL: "",
      GOOFS_TEST_BYOK_KEY: "",
      GOOFS_BYOK_LLM_BASE_URL: "",
      GOOFS_BYOK_LLM_KEY: "",
    },
  });
  try {
    const initial = await desktop.rpc("account.status");
    assert(initial.account.connected === false && initial.account.baseUrl === base, "the server client is configured and signed out");

    const begin = await desktop.rpc("account.authBegin");
    assert(begin.pending === true && begin.authorizeUrl.startsWith(base + "/auth/authorize"), "auth begin returns the server authorize URL");
    const browser = await fetch(begin.authorizeUrl, { redirect: "manual" });
    assert(browser.status === 302, "the fake browser authorize step redirects");
    const location = browser.headers.get("location") || "";
    assert(location.startsWith(begin.redirectUri) && location.includes("code="), "the browser redirects to the desktop loopback");
    const callback = await fetch(location);
    assert(callback.status === 200, "the desktop loopback accepts the callback");
    const finished = await waitFor(async () => {
      const polled = await desktop.rpc("account.authPoll");
      return polled.pending ? null : polled;
    }, { timeout: 10_000, interval: 100, label: "account auth poll" });
    assert(finished.account.connected === true && finished.account.accountId === "acct-e2e", "PKCE login stores a session for the account");
    const synced = await desktop.rpc("account.sync");
    assert(synced.account.connected === true && synced.account.email === "e2e@goofs.local" && synced.account.plan === "pro", "account sync reads email and plan from the server session");
    await desktop.rpc("settings.set", { key: "integration.llm.vendor", value: "openai" });
    await desktop.rpc("settings.set", { key: "integration.llm.model", value: "gpt-4o-mini" });
    const sessionSecrets = JSON.parse(readFileSync(join(desktop.profile, "secrets.json"), "utf8"));
    assert(Object.keys(sessionSecrets.secrets || {}).every((key) => !key.includes("/byok/")), "managed login stores no local LLM BYOK key");

    const llm = await desktop.rpc("llm.complete", { prompt: "hello managed" });
    assert(llm.text === "managed reply" && llm.provider === "managed" && llm.vendor === "managed" && llm.mode === "managed", "default managed LLM uses the server gateway without a local BYOK key");
    const llmCall = gatewayCalls.find((call) => call.path === "/v1/gateway/llm/complete" && call.payload.input.messages.some((message) => message.content === "hello managed"));
    assert(llmCall && llmCall.payload.operation === "llm.complete" && llmCall.payload.input._tag === "llm.complete", "the default managed LLM call matches the gateway contract");
    assert(llmCall.payload.input.messages.some((message) => message.content === "hello managed"), "the managed LLM call forwards the prompt");
    assert(llmCall.payload.model !== "gpt-4o-mini", "managed LLM ignores the stale stored model setting");
    assert(llmCall.authorization.startsWith("Bearer "), "the managed LLM call authenticates with the session");

    await desktop.rpc("settings.set", { key: "integration.llm.mode", value: "managed" });
    const selected = await desktop.rpc("llm.complete", { prompt: "settings managed" });
    assert(selected.text === "managed reply" && selected.provider === "managed" && selected.mode === "managed", "settings-selected managed works with stale vendor and model settings");
    const selectedCall = gatewayCalls.find((call) => call.path === "/v1/gateway/llm/complete" && call.payload.input.messages.some((message) => message.content === "settings managed"));
    assert(selectedCall && selectedCall.payload.model !== "gpt-4o-mini" && selectedCall.authorization.startsWith("Bearer "), "settings-selected managed uses the gateway session despite stale vendor and model settings");

    const tts = await desktop.rpc("integrations.tts.speak", { mode: "managed", text: "hello managed voice", voice: "alloy" });
    assert(Buffer.from(tts.audioBase64, "base64").toString("utf8") === "managed-audio-bytes" && tts.vendor === "managed", "a managed TTS call fetches audio through the server gateway");
    const ttsCall = gatewayCalls.find((call) => call.path === "/v1/gateway/tts/speak");
    assert(ttsCall && ttsCall.payload.input._tag === "tts.speak" && ttsCall.payload.input.text === "hello managed voice", "the managed TTS call matches the gateway contract");

    const managedFailure = await desktop.rpc("llm.complete", { prompt: "managed gateway failure" }).then(() => null, (error) => error);
    assert(managedFailure && managedFailure.code === "vendor_error", "managed gateway errors surface as vendor errors");
    assert(managedFailure.message.includes("gateway failed") && !managedFailure.message.includes("MiniMax API key") && !managedFailure.message.includes("GOOFS_TEST_BYOK_KEY"), "managed gateway errors do not fall back to local BYOK key lookup");
    assert(gatewayCalls.filter((call) => call.payload.input?.messages?.some((message) => message.content === "managed gateway failure")).length === 1, "managed gateway failure reaches only the gateway");
    const failureSecrets = JSON.parse(readFileSync(join(desktop.profile, "secrets.json"), "utf8"));
    assert(Object.keys(failureSecrets.secrets || {}).every((key) => !key.includes("/byok/")), "managed gateway errors do not write a local BYOK key");

    const agentSession = await desktop.rpc("agent.session.create", { kind: "app", title: "managed native agent" });
    const agentTurn = await desktop.rpc("agent.session.message", { sessionId: agentSession.id, content: "use managed native tool" });
    assert(agentTurn.status === "completed" && agentTurn.messages.some((message) => message.role === "assistant" && message.content === "managed paired reply"), "managed agent completes a native tool continuation through the gateway");
    const agentHistory = await desktop.rpc("agent.session.get", { sessionId: agentSession.id });
    const agentTools = agentHistory.messages.filter((message) => message.role === "tool");
    assert(agentTools.length === 1 && agentTools[0].content.includes("workspace.list") && agentTools[0].content.includes('"ok":true'), "managed agent persists the native tool result");
    const agentCalls = gatewayCalls.filter((call) => call.path === "/v2/gateway/llm/complete" && JSON.stringify(call.payload).includes("use managed native tool"));
    assert(agentCalls.length === 2, "managed agent sends a paired native tool continuation through the gateway");
    assert(agentCalls.every((call) => call.authorization.startsWith("Bearer ")), "managed agent calls authenticate with the session");
    assert((agentCalls[0].payload.input.tools || []).some((tool) => tool.name === "list_files"), "managed agent sends native tool definitions to the gateway");
    const continuation = agentCalls[1].payload.input.messages;
    const callMessage = continuation.find((message) => message.role === "assistant" && Array.isArray(message.toolCalls));
    const resultMessage = continuation.find((message) => message.role === "tool" && message.toolCallId === "managed_call_1");
    assert(callMessage && callMessage.toolCalls.length === 1 && callMessage.toolCalls[0].name === "list_files" && Object.keys(callMessage.toolCalls[0].arguments).length === 0, "the native continuation keeps the original empty arguments");
    assert(resultMessage && String(resultMessage.content).includes("workspace.list") && String(resultMessage.content).includes('"ok":true') &&
      JSON.parse(resultMessage.content).value.path === ".", "an omitted list path resolves to the scoped workspace root");
    await desktop.rpc("settings.set", { key: "integration.llm.mode", value: "byok" });
    const changedRoute = await desktop.rpc("agent.session.message", {
      sessionId: agentSession.id, content: "follow up on the same thread",
    }).catch(error => error);
    assert(changedRoute.code === "route_changed", "a pinned managed conversation rejects a route change before key lookup");
    await desktop.rpc("settings.set", { key: "integration.llm.mode", value: "managed" });

    const creation = await desktop.rpc("creation.start", { description: "Raise the score when chat messages arrive." });
    const interpreted = await waitFor(async () => {
      const current = await desktop.rpc("creation.get", { jobId: creation.id });
      return ["awaiting_contract", "failed", "blocked"].includes(current.stage) ? current : null;
    }, { timeout: 10000, interval: 50, label: "managed creation interpretation" });
    assert(interpreted.stage === "awaiting_contract", "managed creation interpretation reaches the contract: " + JSON.stringify(interpreted.error || null));
    assert(interpreted.contract && interpreted.contract.items.some((item) => item.text === "When a viewer chats, the goof raises its score by one."), "managed creation interpretation uses the gateway fixture contract");
    const interpretCalls = gatewayCalls.filter(call => call.payload.input?.messages?.some(message =>
      message.role === "user" && message.content?.includes("Raise the score when chat messages arrive.")));
    assert(interpretCalls.length === 1 && interpretCalls[0].path === "/v2/gateway/llm/complete",
      "a clear request needs one v2 turn without a separate naming pass");
    const [interpretCall] = interpretCalls;
    assert(interpretCall.authorization.startsWith("Bearer ") && interpretCall.payload.model !== "gpt-4o-mini",
      "managed creation uses the managed gateway despite stale settings");
    const policy = interpretCall.payload.input.messages.find(message => message.role === "system").content;
    assert(policy.includes("game phrase") && policy.includes("automatic triggering") && policy.includes("once armed") &&
      policy.includes("obs.stream.stop"), "the broker distinguishes chat games and armed automatic triggers");
    assert(!interpretCall.payload.input.tools?.length && policy.includes("Return one JSON object"),
      "the conversation requests data and has no workspace tools");
    assert(!interpreted.contract.approvedAt && interpreted.contract.items[0].example?.input.kind === "chat",
      "the desktop binds the input and waits for approval");
    const trace = await desktop.rpc("creation.trace", { jobId: creation.id });
    assert(trace.events.some(row => row.kind === "model_call" && row.payload.estimated && row.payload.inputTokens === 12),
      "metered estimates retain the gateway flag in the saved job");
    await desktop.rpc("creation.approve", { jobId: creation.id, ifUpdatedAt: interpreted.updatedAt });
    const installed = await waitFor(async () => {
      const current = await desktop.rpc("creation.get", { jobId: creation.id });
      return ["done", "failed", "blocked"].includes(current.stage) && current;
    }, { timeout: 60000, label: "managed scoped edit and delivery" });
    assert(installed.stage === "done", "the builder applies a linked partial edit: " + JSON.stringify(installed.error));
    const build = gatewayCalls.filter(call => call.payload.input?.tools?.some(tool => tool.name === "edit_file"));
    const edit = build.at(-1)?.payload.input.messages.find(message => message.toolCalls?.some(call => call.id === "repair"));
    const result = build.at(-1)?.payload.input.messages.find(message => message.toolCallId === "repair");
    assert(build.length === 2 && edit?.toolCalls[1].name === "edit" && edit.toolCalls[1].arguments.file_path === "logic.ts" &&
      JSON.parse(result.content).value.digest === sha256Hex(Buffer.from(FIXED_LOGIC)),
      "the native edit keeps its original arguments and the full result digest");
    assert(!agentCalls[0].payload.input.tools.some(tool => tool.name === "edit_file"), "partial edits stay within the builder");

    assert(expired.every(name => !existsSync(join(diagnostics, name))) && existsSync(join(diagnostics, "unrelated.jsonl")),
      "retention removes only expired diagnostic files");
    const files = readdirSync(diagnostics);
    assert(!files.some(name => name.startsWith("content-")), "private content capture is opt-in");
    const streams = files.filter(name => /^events-\d+\.jsonl$/.test(name)).map(name => join(diagnostics, name));
    if (process.platform !== "win32") {
      assert([diagnostics, ...streams].every(path => (statSync(path).mode & 0o077) === 0), "diagnostics are owner-only");
    }
    const metadata = streams.map(file => readFileSync(file, "utf8")).join("\n");
    for (const raw of ["Raise the score", "use managed native tool", "managed paired reply", interpretCall.authorization.slice(7)]) {
      assert(!metadata.includes(raw), "desktop diagnostics omit prompts, responses and credentials");
    }
    const rows = metadata.split("\n").filter(Boolean).map(line => JSON.parse(line));
    const requestId = interpretCall.payload.requestId;
    assert(rows.some(row => row.jobId === creation.id && row.requestId === requestId), "the job links to its actual gateway request");
    assert(agentCalls.every(call => rows.some(row => row.sessionId === agentSession.id && row.requestId === call.payload.requestId)),
      "each agent turn links to its own request");
    const serverDir = join(profile, "gateway-diagnostics");
    mkdirSync(serverDir);
    const stamp = Math.floor(Date.now() / 86_400_000);
    const fixture = { tsMs: Date.now(), event: "gateway.response", requestId, logRef: "a".repeat(32), durationMs: 42, prompt: "excluded-sentinel" };
    writeFileSync(join(serverDir, `events-${stamp}.jsonl`), [fixture, { ...fixture, requestId: agentCalls[0].payload.requestId }].map(row => JSON.stringify(row)).join("\n") + "\n{");
    writeFileSync(join(diagnostics, `content-${stamp}.jsonl`), JSON.stringify({ ...fixture, event: "creation.brief" }));
    const report = spawnSync(process.execPath, ["scripts/debug.mjs", "diagnostics", creation.id, "--profile", profile, "--server-dir", serverDir],
      { cwd: repoRoot, encoding: "utf8" });
    assert(report.status === 0 && report.stdout.includes("gateway.response") && report.stdout.includes(requestId),
      "the CLI joins the local gateway record despite a partial trailing line");
    assert(!report.stdout.includes("excluded-sentinel") && !report.stdout.includes("creation.brief") &&
      !report.stdout.includes(agentCalls[0].payload.requestId), "the report excludes private fields, private files and other sessions");

    const cacheRoot = mkdtempSync(join(tmpdir(), "goofs-e2e-cache-"));
    const cacheDir = join(cacheRoot, "diagnostics");
    mkdirSync(cacheDir);
    const cacheStamp = Math.floor(Date.now() / 86_400_000);
    const cacheJob = "1".repeat(32);
    const cacheSession = "2".repeat(32);
    const cacheRequest = "3".repeat(32);
    const cacheRows = [
      { tsMs: 1, event: "creation.stage", jobId: cacheJob, sessionId: cacheSession },
      { tsMs: 2, event: "gateway.response", route: "/v1/gateway", sessionId: cacheSession, requestId: cacheRequest, inputTokens: 100, cachedInputTokens: 40, model: "model-a" },
      { tsMs: 3, event: "model.response", sessionId: cacheSession, requestId: cacheRequest, inputTokens: 100, outputTokens: 12, estimated: true, model: "desktop-model", stage: "build" },
      { tsMs: 4, event: "gateway.response", route: "/v1/gateway", sessionId: cacheSession, requestId: cacheRequest, inputTokens: 100, cachedInputTokens: 40, replayed: true },
      { tsMs: 5, event: "gateway.response", route: "/v1/gateway", sessionId: cacheSession, requestId: "4".repeat(32), inputTokens: 50, outputTokens: 10, cachedInputTokens: 0, model: "model-a", stage: "build" },
      { tsMs: 6, event: "gateway.response", route: "/v1/gateway", sessionId: cacheSession, requestId: "5".repeat(32), inputTokens: 999, model: "model-b", stage: "repair" },
      { tsMs: 7, event: "gateway.response", route: "/v1/gateway", sessionId: cacheSession, requestId: "6".repeat(32), inputTokens: 10, cachedInputTokens: 30, cacheInvalid: "above_prompt", model: "model-b", stage: "repair" },
      { tsMs: 8, event: "gateway.response", route: "/v1/gateway", sessionId: cacheSession, requestId: "7".repeat(32), inputTokens: 20, cachedInputTokens: -5, model: "__proto__" },
      { tsMs: 9, event: "gateway.response", route: "/v1/gateway", sessionId: cacheSession, requestId: "8".repeat(32), inputTokens: 30, cachedInputTokens: 12.5, model: "model-c" },
      { tsMs: 10, event: "gateway.response", route: "/v1/gateway", sessionId: cacheSession, requestId: "9".repeat(32), characters: 12 },
      { tsMs: 11, event: "gateway.error", operation: "tts.speak", sessionId: cacheSession, requestId: "a".repeat(32) },
      { tsMs: 12, event: "model.request", sessionId: cacheSession, requestId: "b".repeat(32) },
      { tsMs: 13, event: "gateway.error", operation: "llm.complete", sessionId: cacheSession, requestId: "b".repeat(32) },
      { tsMs: 14, event: "model.error", sessionId: cacheSession, requestId: "b".repeat(32) },
      { tsMs: 15, event: "gateway.request", operation: "llm.complete", sessionId: cacheSession, requestId: "c".repeat(32) },
      { tsMs: 16, event: "model.response", sessionId: cacheSession, requestId: "d".repeat(32), inputTokens: 100, outputTokens: 4 },
      { tsMs: 17, event: "gateway.response", sessionId: cacheSession, requestId: "d".repeat(32), replayed: true, inputTokens: 100, outputTokens: 4 },
    ];
    writeFileSync(join(cacheDir, `events-${cacheStamp}.jsonl`), cacheRows.map(row => JSON.stringify(row)).join("\n") + "\n");
    const cacheRun = spawnSync(process.execPath, ["scripts/debug.mjs", "diagnostics", cacheJob, "--profile", cacheRoot, "--server-dir", cacheDir,
      "--input-usd-per-million", "1", "--output-usd-per-million", "2", "--cached-input-usd-per-million", "0.02"],
      { cwd: repoRoot, encoding: "utf8" });
    assert(cacheRun.status === 0, "the diagnostics CLI reads the cache fixture: " + cacheRun.stderr);
    const cacheReport = JSON.parse(cacheRun.stdout);
    assertEqual(cacheReport.cache.calls, 8, "cache summary counts each request once");
    assertEqual(cacheReport.cache.reportedCalls, 5, "cache summary counts reported calls");
    assertEqual(cacheReport.cache.invalidCalls, 3, "cache summary flags invalid counts");
    assertEqual(cacheReport.cache.unknownCalls, 3, "an absent cache report is unknown");
    assertEqual(cacheReport.cache.replayedRows, 2, "cache summary skips replays");
    assertEqual(cacheReport.cache.collapsedRows, 3, "cache summary collapses repeated request rows");
    assertEqual(cacheReport.cache.promptInputTokens, 150, "invalid counts leave the hit rate denominator");
    assertEqual(cacheReport.cache.cachedInputTokens, 40, "invalid counts leave the hit rate numerator");
    assertEqual(cacheReport.cache.knownFreshInputTokens, 110, "fresh input excludes both cache reads and unknown prompts");
    assertEqual(cacheReport.cache.unknownCacheInputTokens, 1059, "unpriced input includes absent and invalid cache figures once");
    assertEqual(cacheReport.cache.outputTokens, 22, "the desktop can supply missing output for the matching request");
    assertEqual(cacheReport.cache.missingUsageCalls, 6, "an LLM error and an interrupted request each count once alongside partial usage");
    assertEqual(cacheReport.cache.estimatedUsageCalls, 1, "an estimated fallback completion stays marked in a merged request");
    assertEqual(cacheReport.cache.estimatedUsd, null, "incomplete diagnostics cannot give a complete price");
    assertEqual(cacheReport.cache.hitRate, 40 / 150, "hit rate covers valid cached over prompt input");
    assertEqual(cacheReport.cache.reportingCoverage, 5 / 8, "reporting coverage includes invalid reports");
    assert(Array.isArray(cacheReport.cache.byModel) && Array.isArray(cacheReport.cache.byStage), "aggregates are entry arrays");
    const modelA = cacheReport.cache.byModel.find((entry) => entry.model === "model-a");
    assertEqual(modelA.estimatedUsd, (110 + 40 * .02 + 22 * 2) / 1e6, "merged diagnostics price each metered request once");
    assertEqual(modelA?.hitRate, 40 / 150, "the model aggregate uses the gateway model");
    assert(cacheReport.cache.byModel.every((entry) => entry.model !== "desktop-model"), "a desktop model label does not override the gateway model");
    const stageBuild = cacheReport.cache.byStage.find((entry) => entry.stage === "build");
    assertEqual(stageBuild?.promptInputTokens, 150, "the stage aggregate uses the desktop stage");
    const protoModel = cacheReport.cache.byModel.find((entry) => entry.model === "__proto__");
    assertEqual(protoModel?.invalidCalls, 1, "a prototype-like model name stays a plain entry");
    assertEqual({}.invalidCalls, undefined, "a model name cannot pollute prototypes");
    rmSync(cacheRoot, { recursive: true, force: true });

    await fetch(base + "/test/expire-session", { method: "POST" });
    const expiredSession = await desktop.rpc("account.sync");
    assert(expiredSession.account.connected === true && expiredSession.account.accountId === "acct-e2e", "an expired session is refreshed and rotated");
    const afterRefresh = await desktop.rpc("integrations.llm.complete", { prompt: "after refresh" });
    assert(afterRefresh.text === "managed reply", "a managed call works with the rotated session");
    const refreshedCall = gatewayCalls.find((call) => call.path === "/v1/gateway/llm/complete" && call.payload.input.messages.some((message) => message.content === "after refresh"));
    assert(refreshedCall && refreshedCall.authorization.startsWith("Bearer "), "the refreshed managed call reaches the gateway with the rotated session");
    const retried = await desktop.rpc("integrations.llm.complete", { prompt: "rotate during completion" });
    assert(retried.text === "managed reply" && retryIds.length === 2 && retryIds[0] !== retryIds[1],
      "a gateway 401 rotates the session and retries once with a fresh request ID");
    const attempts = streams.flatMap(path => readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line)))
      .filter(row => retryIds.includes(row.requestId));
    for (const [i, id] of retryIds.entries()) {
      const events = attempts.filter(row => row.requestId === id);
      assert(events.some(row => row.event === "model.request") &&
        events.some(row => row.event === (i ? "model.response" : "model.error")) &&
        events.every(row => row.attempt === i + 1 && row.refresh === Boolean(i)),
        "request and outcome agree on gateway attempt " + (i + 1));
    }

    await expectRpcError(desktop.rpc("integrations.llm.complete", { prompt: "reject refresh during completion" }), "server_error");
    const afterFailure = streams.map(path => readFileSync(path, "utf8")).join("\n");
    assert(!afterFailure.includes("private-refresh-failure") && afterFailure.split("\n").filter(Boolean)
      .map(line => JSON.parse(line)).some(row => row.event === "model.error" && row.refresh &&
        row.attempt === 2 && row.errorCategory === "server_error"),
      "a failed refresh records its own attempt and category without the server message");

    const exported = await desktop.rpc("goofs.export", { goofId: "chat-chaos-meter" });
    libraryBytes = Buffer.from(exported.bytesBase64, "base64");
    librarySignature = "0".repeat(128);
    const tampered = await desktop.rpc("server.library.sync");
    assert(tampered.cached.length === 0 && tampered.errors.length === 1 && tampered.errors[0].code === "invalid_signature", "a curated artifact with a bad signature is rejected");
    librarySignature = signHex(libraryBytes);
    const syncedLibrary = await desktop.rpc("server.library.sync");
    assert(syncedLibrary.cached.length === 1 && syncedLibrary.errors.length === 0 && syncedLibrary.cached[0].signature === "curated", "a signed curated artifact is cached as curated");
    const libraryList = await desktop.rpc("library.list");
    assert(libraryList.some((item) => item.id === "chat-chaos-meter" && item.version === "1.0.1" && item.channel === "curated"), "the synced curated artifact is listed");
    const staged = await desktop.rpc("library.install", { id: "chat-chaos-meter" });
    assert(staged.status === "staged" && staged.ok === true && staged.signature === "curated", "a curated artifact stages through the import pipeline");
    const consents = staged.preview.requiredPermissions.map((permission) => ({ action: permission.action, resource: permission.resource, effect: "allow" }));
    const installedCurated = await desktop.rpc("goofs.importDecide", {
      sessionId: staged.id,
      decision: "install_enabled",
      newId: "curated-install",
      consents,
    });
    assert(installedCurated.status === "installed_enabled" && installedCurated.goofId === "curated-install" && installedCurated.enabled === true, "a verified library artifact installs into the workspace after consent");
    const afterInstallList = await desktop.rpc("goofs.list");
    assert(afterInstallList.goofs.some((goof) => goof.id === "curated-install" && goof.origin === "workspace"), "the installed curated artifact is listed in the workspace");
    const unsignedBody = Buffer.from("unsigned artifact bytes");
    const unsigned = await expectRpcError(
      desktop.rpc("library.cache", {
        id: "unsigned-goof",
        channel: "curated",
        version: "1.0.0",
        digest: sha256Hex(unsignedBody),
        bodyBase64: unsignedBody.toString("base64"),
      }),
      "invalid_signature",
    );
    assert(unsigned && unsigned.code === "invalid_signature", "an unsigned artifact is rejected by the library store");

    const update = await desktop.rpc("server.updates.check", { currentSequence: 0, channel: "stable" });
    assert(update.updateAvailable === true && update.sequence === 1 && update.releaseId === "0.2.0", "the update check returns a newer signed release");
    assert(updateChecks[0].platform === "linux" && updateChecks[0].arch === "x64" && updateChecks[0].channel === "stable", "the update check reports platform, arch and channel");
    const downloaded = await desktop.rpc("server.updates.download", { manifest: update.manifest });
    assert(downloaded.verified === true && downloaded.bytes > 0 && existsSync(downloaded.path), "the update artifact downloads and verifies");
    assert(readFileSync(downloaded.path, "utf8") === "goofs-factory update artifact v1\n", "the downloaded update bytes match the signed artifact");
    const badManifest = { ...update.manifest, signature: "f".repeat(128) };
    const badUpdate = await expectRpcError(
      desktop.rpc("server.updates.download", { manifest: badManifest }),
      "invalid_signature",
    );
    assert(badUpdate && badUpdate.code === "invalid_signature", "a manifest with a bad signature is rejected");
    const rollback = await expectRpcError(
      desktop.rpc("server.updates.check", { currentSequence: 5, channel: "stable" }),
      "invalid_signature",
    );
    assert(rollback && rollback.code === "invalid_signature", "a release sequence that moves backwards is refused");

    const installedUpdate = await desktop.rpc("server.updates.install", { manifest: update.manifest });
    assert(installedUpdate.installed === true && installedUpdate.releaseId === "0.2.0" && installedUpdate.sequence === 1 && existsSync(installedUpdate.path), "the downloaded update installs into the staged update slot");
    assert(readFileSync(installedUpdate.path, "utf8") === "goofs-factory update artifact v1\n", "the installed update carries the verified release bytes");
    const statusAfterInstall = await desktop.rpc("server.updates.status");
    assert(statusAfterInstall.installed.releaseId === "0.2.0" && statusAfterInstall.channels.stable.sequence === 1, "update status records the installed release and channel head");
    const unchanged = await desktop.rpc("server.updates.check", { currentSequence: 0, channel: "stable" });
    assert(unchanged.updateAvailable === false && unchanged.currentSequence === 1, "the installed sequence counts as current even when the caller passes zero");

    await fetch(base + "/test/update-config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sequence: 2, releaseId: "0.3.0", content: "goofs-factory update artifact v2\n", publishedAtMs: Date.now() }),
    });
    const second = await desktop.rpc("server.updates.check", { currentSequence: 0, channel: "stable" });
    assert(second.updateAvailable === true && second.sequence === 2 && second.releaseId === "0.3.0", "a newer release is offered after install");
    const secondDownloaded = await desktop.rpc("server.updates.download", { manifest: second.manifest });
    assert(readFileSync(secondDownloaded.path, "utf8") === "goofs-factory update artifact v2\n", "the second release downloads with its own bytes");
    const secondInstalled = await desktop.rpc("server.updates.install", { manifest: second.manifest });
    assert(secondInstalled.sequence === 2 && secondInstalled.previousReleaseId === "0.2.0" && secondInstalled.previousSequence === 1, "installing a second release keeps the previous one for rollback");
    assert(readFileSync(secondInstalled.path, "utf8") === "goofs-factory update artifact v2\n", "the second release is live in the install slot");
    const rolledBack = await desktop.rpc("server.updates.rollback");
    assert(rolledBack.rolledBack === true && rolledBack.releaseId === "0.2.0" && rolledBack.sequence === 1, "rollback restores the previous release");
    assert(readFileSync(rolledBack.path, "utf8") === "goofs-factory update artifact v1\n", "rollback restores the previous verified bytes");
    const statusAfterRollback = await desktop.rpc("server.updates.status");
    assert(statusAfterRollback.installed.releaseId === "0.2.0" && statusAfterRollback.installed.previous === undefined, "rollback clears the previous slot");

    await fetch(base + "/test/update-config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sequence: 3, releaseId: "0.4.0", content: "stale release\n", publishedAtMs: Date.now() - 31 * 24 * 60 * 60 * 1000 }),
    });
    const stale = await expectRpcError(
      desktop.rpc("server.updates.check", { currentSequence: 0, channel: "stable" }),
      "invalid_signature",
    );
    assert(stale && stale.code === "invalid_signature" && /stale/.test(stale.message), "a signed manifest older than the freshness window is refused as stale");
    const unknownChannel = await expectRpcError(
      desktop.rpc("server.updates.check", { currentSequence: 0, channel: "nightly" }),
      "invalid_response",
    );
    assert(unknownChannel && unknownChannel.code === "invalid_response", "unknown update channels are refused before any request");

    await fetch(base + "/test/expire-refresh", { method: "POST" });
    const rejectedRefresh = await expectRpcError(desktop.rpc("account.sync"), "unauthorized");
    assert(rejectedRefresh && rejectedRefresh.code === "unauthorized", "a rejected refresh token fails account sync");
    const afterRejectedRefresh = await desktop.rpc("account.status");
    assert(afterRejectedRefresh.account.connected === false, "a rejected refresh token clears the stored session");

    const loggedOut = await desktop.rpc("account.logout");
    assert(loggedOut.account.connected === false, "logout clears the stored session");
    const managedAfterLogout = await expectRpcError(
      desktop.rpc("integrations.llm.complete", { mode: "managed", prompt: "no session" }),
      "not_configured",
    );
    assert(managedAfterLogout && managedAfterLogout.code === "not_configured" && !managedAfterLogout.message.includes("MiniMax API key"), "managed calls need a signed-in account and never fall back to a local key");
  } finally {
    await desktop.close();
    await new Promise((resolve) => server.close(resolve));
    rmSync(profile, { recursive: true, force: true });
  }
}
