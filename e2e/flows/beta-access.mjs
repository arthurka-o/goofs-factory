import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { startPostgres } from "../lib/postgres.mjs";
import { startServer } from "../lib/server.mjs";
import { sha256Hex } from "../lib/util.mjs";

export default async function run() {
  const postgres = await startPostgres();
  const databaseUrl = postgres.url("beta_access");
  const client = "beta-test-client";
  const code = randomBytes(32).toString("hex");
  const spare = randomBytes(32).toString("hex");
  const tokens = new Map();
  function user(overrides) {
    const token = randomBytes(24).toString("hex");
    tokens.set(token, { client_id: client, user_id: "123", login: "tester", expires_in: 60, ...overrides });
    return token;
  }
  const first = user();
  const second = user({ user_id: "456", login: "another" });
  const redirect = user();
  let requests = 0;
  let followed = false;
  const twitch = createServer((req, res) => {
    requests++;
    if (req.url === "/redirect") followed = true;
    const token = req.headers.authorization?.match(/^Bearer (\w+)$/)?.[1];
    if (req.method !== "GET" || req.url !== "/oauth2/validate" || !tokens.has(token)) {
      res.writeHead(401).end(req.headers.authorization);
    } else if (token === redirect) {
      res.writeHead(302, { location: "/redirect" }).end();
    } else {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(tokens.get(token)));
    }
  });
  let server;
  try {
    twitch.listen(0, "127.0.0.1");
    await once(twitch, "listening");
    const start = (id) => startServer({
      databaseUrl,
      env: { BETA_TWITCH_CLIENT_ID: id, TEST_TWITCH_PORT: String(twitch.address().port) },
    });
    const request = async (path, token, body, headers = {}) => {
      if (token) headers.authorization = `Bearer ${token}`;
      if (body !== undefined) headers["content-type"] = "application/json";
      const response = await fetch(server.base + path, {
        method: body === undefined ? "GET" : "POST", headers, body: JSON.stringify(body),
      });
      const text = await response.text();
      if (!response.ok) {
        assert(!token || !text.includes(token));
        assert(!text.toLowerCase().includes(code));
      }
      return { status: response.status, body: JSON.parse(text) };
    };
    const login = (token, inviteCode) => request("/v1/beta/twitch", token, { inviteCode });
    const session = (auth) => request("/v1/auth/session", auth.sessionToken);
    const refresh = (auth) => request("/v1/auth/refresh", null, { refreshToken: auth.refreshToken });
    const control = async (command) => {
      const result = await request("/test/beta/invites", null, command, { "x-test-key": server.testControlKey });
      assert.equal(result.status, 200);
      assert.equal(result.body, 1);
    };

    server = await start(" ");
    assert.equal((await login(first, code)).status, 503);
    assert.equal(requests, 0);
    await server.stop();
    server = await start(client);
    for (const path of ["/auth/authorize", "/v1/auth/authorize", "/v1/billing/subscription"]) {
      assert.equal((await request(path)).status, 404);
    }
    for (const path of ["/auth/authorize", "/v1/billing/checkout", "/v1/billing/portal", "/v1/billing/webhook", "/webhooks/stripe"]) {
      assert.equal((await request(path, null, {})).status, 404);
    }
    await control({ seed: sha256Hex(code) });
    await control({ seed: sha256Hex(spare) });
    const invalid = randomBytes(24).toString("hex");
    for (const token of [null, invalid, user({ client_id: "other" }), user({ expires_in: 0 }),
      user({ login: "" }), user({ user_id: "1a" }), user({ user_id: undefined })]) {
      assert.equal((await login(token, code)).status, 401);
    }
    assert.equal((await login(redirect, code)).status, 503);
    assert.equal(followed, false);
    assert.equal((await login(first)).status, 403);
    assert.equal((await login(first, "invalid")).status, 403);

    const normalized = `  ${code.toUpperCase()}  `;
    const race = await Promise.all([login(first, normalized), login(second, normalized)]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 403]);
    const winner = race.findIndex(r => r.status === 200);
    const auth = race[winner].body;
    const id = winner === 0 ? "123" : "456";
    const other = winner === 0 ? second : first;
    assert.deepEqual(Object.keys(auth).sort(), ["accountId", "expiresAtMs", "refreshToken", "sessionToken"]);
    assert.equal(auth.accountId, `twitch:${id}`);
    assert.equal((await login(other, code)).status, 403);
    const current = await session(auth);
    assert.equal(current.status, 200);
    assert.equal(current.body.plan, "pro");
    assert.equal(current.body.subscriptionStatus, "trialing");
    assert.equal((await request("/v1/quota", auth.sessionToken)).status, 200);
    const rotated = await refresh(auth);
    assert.equal(rotated.status, 200);
    assert.equal((await session(auth)).status, 401);
    const renamed = user({ user_id: id, login: "renamed" });
    const again = await login(renamed);
    assert.equal(again.status, 200);
    assert.equal(again.body.accountId, auth.accountId);
    assert.equal((await request("/v1/auth/logout", again.body.sessionToken, {})).status, 200);
    assert.equal((await refresh(again.body)).status, 401);
    const extra = await login(renamed, spare);
    assert.equal(extra.status, 200);
    await control({ revoke: auth.accountId });
    for (const issued of [rotated.body, extra.body]) {
      assert.equal((await session(issued)).status, 401);
      assert.equal((await refresh(issued)).status, 401);
    }
    assert.equal((await login(renamed)).status, 403);
    assert.equal((await login(renamed, spare)).status, 403);
    assert.equal((await login(other, spare)).status, 200);
    await server.stop();
    const logs = server.stderr().toLowerCase();
    const secrets = [code, spare, invalid, ...tokens.keys()];
    for (const secret of secrets) assert(!logs.includes(secret));
    for (const entry of readdirSync(postgres.dataDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const bytes = readFileSync(join(entry.parentPath, entry.name));
      for (const secret of [...secrets, code.toUpperCase()]) assert(!bytes.includes(secret));
    }
  } finally {
    await server?.stop();
    twitch.close();
    postgres.stop();
  }
}
