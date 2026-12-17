import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { startDesktop } from "../lib/desktop.mjs";
import { assert, expectRpcError, freePort, readJson, sha256Hex, waitFor } from "../lib/util.mjs";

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
  const updateChecks = [];
  let libraryBytes = null;
  let librarySignature = null;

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
    if (req.method === "POST" && url.pathname === "/v1/gateway/llm/complete") {
      const session = currentSession(req);
      if (!session) return sendJson(res, 401, { tag: "unauthorized", message: "no session" });
      const payload = JSON.parse(body.toString("utf8") || "{}");
      gatewayCalls.push({ path: url.pathname, payload, authorization: req.headers.authorization });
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
      const updateBytes = Buffer.from("goofs-factory update artifact v1\n");
      const digest = sha256Hex(updateBytes);
      const manifest = {
        sequence: 1,
        releaseId: "0.2.0",
        channel: "stable",
        publishedAtMs: Date.now(),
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
      res.end(Buffer.from("goofs-factory update artifact v1\n"));
      return;
    }
    if (req.method === "POST" && url.pathname === "/test/expire-session") {
      sessions.clear();
      return sendJson(res, 200, { expired: true });
    }
    return sendJson(res, 404, { tag: "not_found", message: "unknown route" });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const desktop = await startDesktop({
    env: {
      GOOFS_SERVER_URL: base,
      GOOFS_LIBRARY_PUBKEY: publicHex,
      GOOFS_UPDATE_PUBKEY: publicHex,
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

    const llm = await desktop.rpc("integrations.llm.complete", { mode: "managed", prompt: "hello managed", model: "default" });
    assert(llm.text === "managed reply" && llm.provider === "managed" && llm.vendor === "managed", "a managed LLM call uses the server gateway");
    const llmCall = gatewayCalls.find((call) => call.path === "/v1/gateway/llm/complete");
    assert(llmCall && llmCall.payload.operation === "llm.complete" && llmCall.payload.input._tag === "llm.complete", "the managed LLM call matches the gateway contract");
    assert(llmCall.payload.input.messages.some((message) => message.content === "hello managed"), "the managed LLM call forwards the prompt");
    assert(llmCall.authorization.startsWith("Bearer "), "the managed LLM call authenticates with the session");
    const tts = await desktop.rpc("integrations.tts.speak", { mode: "managed", text: "hello managed voice", voice: "alloy" });
    assert(Buffer.from(tts.audioBase64, "base64").toString("utf8") === "managed-audio-bytes" && tts.vendor === "managed", "a managed TTS call fetches audio through the server gateway");
    const ttsCall = gatewayCalls.find((call) => call.path === "/v1/gateway/tts/speak");
    assert(ttsCall && ttsCall.payload.input._tag === "tts.speak" && ttsCall.payload.input.text === "hello managed voice", "the managed TTS call matches the gateway contract");

    await fetch(base + "/test/expire-session", { method: "POST" });
    const expiredSession = await desktop.rpc("account.sync");
    assert(expiredSession.account.connected === true && expiredSession.account.accountId === "acct-e2e", "an expired session is refreshed and rotated");
    const afterRefresh = await desktop.rpc("integrations.llm.complete", { mode: "managed", prompt: "after refresh" });
    assert(afterRefresh.text === "managed reply", "a managed call works with the rotated session");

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

    const loggedOut = await desktop.rpc("account.logout");
    assert(loggedOut.account.connected === false, "logout clears the stored session");
    const managedAfterLogout = await expectRpcError(
      desktop.rpc("integrations.llm.complete", { mode: "managed", prompt: "no session" }),
      "not_configured",
    );
    assert(managedAfterLogout && managedAfterLogout.code === "not_configured", "managed calls need a signed-in account");
  } finally {
    await desktop.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
