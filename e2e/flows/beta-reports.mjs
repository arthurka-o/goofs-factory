import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";
import { startPostgres } from "../lib/postgres.mjs";
import { startServer } from "../lib/server.mjs";
import { readJson, sha256Hex, waitFor } from "../lib/util.mjs";

export default async function run() {
  const pg = await startPostgres();
  const databaseUrl = pg.url("reports");
  const db = postgres(databaseUrl, { max: 1 });
  const start = () => startServer({ databaseUrl, env: { BETA_TWITCH_CLIENT_ID: "reports-test" } });
  const tokens = ["regular", "twitch:1", "twitch:2"].map(() => randomBytes(32).toString("hex"));
  let server;
  try {
    server = await start();
    const now = Date.now();
    for (const [i, token] of tokens.entries()) {
      const account = i ? `twitch:${i}` : "regular";
      await db`INSERT INTO accounts (id, created_at_ms, updated_at_ms) VALUES (${account}, ${now}, ${now})`;
      if (i) await db`INSERT INTO beta_invites (code_hash, account_id, twitch_login, claimed_at_ms)
        VALUES (${sha256Hex(randomUUID())}, ${account}, 'tester', ${now})`;
      await db`INSERT INTO sessions (id, account_id, token_hash, created_at_ms, expires_at_ms)
        VALUES (${randomUUID()}, ${account}, ${sha256Hex(token)}, ${now}, ${now + 3600000})`;
    }
    const send = async (body, user = 1) => readJson(await fetch(server.base + "/v1/beta/reports", {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${tokens[user]}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    const diagnostics = { version: "1.0", platform: "linux", screen: "studio_2", events: ["open-modal"] };
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const message = randomUUID();
    const reportId = randomUUID();
    const feedback = { reportId, kind: "feedback", message, diagnostics, screenshotPng: [png.slice(0, 7), png.slice(7)] };
    const crash = { reportId: randomUUID(), kind: "crash", diagnostics };
    assert.equal((await send(feedback, -1)).status, 401);
    assert.equal((await send(feedback, 0)).status, 403);
    assert.equal((await send()).status, 405);
    for (const patch of [
      { reportId: "123" }, { kind: "other" }, { kind: "error" }, { message: undefined },
      { message: "" }, { message: "x".repeat(4001) }, { diagnostics: { ...diagnostics, platform: "other" } },
      { diagnostics: { ...diagnostics, events: ["bad.url"] } }, { diagnostics: { ...diagnostics, screen: "A" } },
      { diagnostics: { ...diagnostics, events: Array(21).fill("a") } }, { extra: message },
      { screenshotPng: [] }, { screenshotPng: ["%"] }, { screenshotPng: [png.slice(0, 16)] },
      { screenshotPng: ["A".repeat(65537)] }, { screenshotPng: Array(44).fill("A") },
      { screenshotPng: Array(43).fill("A".repeat(65536)) },
    ]) {
      const result = await send({ ...feedback, ...patch });
      assert.equal(result.status, 400);
      assert(!result.text.includes(message));
    }
    for (const patch of [{ diagnostics: undefined }, { diagnostics: Object.values(diagnostics) }, { message }, { screenshotPng: [png] }, { message: null }]) {
      assert.equal((await send({ ...crash, ...patch })).status, 400);
    }
    assert.equal((await send({ ...feedback, message: "x".repeat(2_900_000) })).status, 413);
    for (const result of await Promise.all([send(feedback), send({ ...feedback, screenshotPng: [png] })])) {
      assert.equal(result.status, 200);
      assert.deepEqual(result.body, { reportId });
    }
    assert.equal((await send({ ...feedback, message: "changed" })).status, 409);
    const rows = await db`SELECT * FROM beta_reports`;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].account_id, "twitch:1");
    assert.equal(rows[0].message, message);
    assert.deepEqual(rows[0].diagnostics, diagnostics);
    assert.equal(rows[0].screenshot_png.toString("base64"), png);
    assert.equal((await send({ reportId, kind: "feedback", message: "other" }, 2)).status, 200);
    const rating = {
      jobId: randomUUID(), goofId: "vote", version: "0.1.0", treeSha256: "a".repeat(64),
      verdict: "changes", context: "rehearsal", interactions: 3, failures: 0,
      request: "Count votes", conversation: [{ role: "user", text: "Only once" }],
      approved: ["Count each vote once"], source: [{ path: "logic.ts", content: ["export {}", "\n"] }],
      harness: "1.0-c0ffee1", isRevision: false, contractRevision: 1, checks: [{ kind: "verification", ok: true }],
      calls: [{ stage: "builder", model: "mock", estimated: false }], stages: ["delivered"], partial: false,
    };
    const rated = { reportId: randomUUID(), kind: "feedback", message: "Too small", diagnostics, rating };
    for (const change of [
      { rating: null }, { screenshotPng: [png] }, { diagnostics: undefined },
      { rating: { ...rating, verdict: "unknown" } }, { rating: { ...rating, interactions: 0 } },
      { rating: { ...rating, context: "created" } }, { rating: { ...rating, failures: 4 } },
      { rating: { ...rating, calls: [{ stage: "builder", inputTokens: 10, cachedInputTokens: 11 }] } },
      { rating: { ...rating, request: "\0" } }, { rating: { ...rating, token: "secret" } },
      { rating: { ...rating, source: [{ path: "../logic.ts", content: [] }] } },
      { rating: { ...rating, source: [{ path: ".env", content: [] }] } },
      { rating: { ...rating, source: [{ path: "assets/chat.ts", content: [] }] } },
      { rating: { ...rating, source: [...rating.source, ...rating.source] } },
    ]) assert.equal((await send({ ...rated, ...change }, 2)).status, 400);
    assert.equal((await send({ ...crash, rating }, 2)).status, 400);
    assert.equal((await send(rated, 0)).status, 403);
    for (const response of await Promise.all([send(rated, 2), send(rated, 2)])) assert.equal(response.status, 200);
    const updated = { ...rated, rating: { ...rating, verdict: "loved" } };
    assert.equal((await send(updated, 2)).status, 409);
    assert.equal((await send({ ...updated, reportId: randomUUID() }, 2)).status, 200);
    const saved = await db`SELECT rating FROM beta_reports WHERE account_id = 'twitch:2' AND rating IS NOT NULL`;
    assert.equal(saved.length, 2);
    assert.deepEqual(saved.find(r => r.rating.verdict === "changes").rating, rating);
    assert.equal((await send(crash)).status, 200);
    const error = () => send({ ...crash, kind: "error", reportId: randomUUID() });
    for (let i = 0; i < 7; i++) assert.equal((await error()).status, 200);
    assert.deepEqual((await Promise.all([error(), error()])).map(r => r.status).sort(), [200, 429]);
    assert.equal((await send(feedback)).status, 200);
    await db`UPDATE beta_invites SET revoked_at_ms = ${now} WHERE account_id = 'twitch:1'`;
    assert.equal((await send(feedback)).status, 401);
    await server.stop();
    assert(!server.stderr().includes(message));
    await db`UPDATE beta_reports SET created_at_ms = ${now - 30 * 86400000} WHERE account_id = 'twitch:1' OR rating IS NOT NULL`;
    server = await start();
    await waitFor(async () => (await db`SELECT account_id FROM beta_reports`).length === 1,
      { label: "expired report cleanup", timeout: 5000 });
    assert.equal((await db`SELECT account_id FROM beta_reports`)[0].account_id, "twitch:2");
  } finally {
    await db.end();
    await server?.stop();
    pg.stop();
  }
}
