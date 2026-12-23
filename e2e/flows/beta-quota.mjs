import assert from "node:assert/strict";
import postgres from "postgres";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { startPostgres } from "../lib/postgres.mjs";
import { startServer } from "../lib/server.mjs";
import { readJson } from "../lib/util.mjs";

function cycleStart(now) {
  const anchor = (month) => {
    const year = now.getUTCFullYear();
    const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return Date.UTC(year, month, Math.min(30, last), 12, 11, 50);
  };
  const month = now.getUTCMonth();
  return anchor(month) <= now.getTime() ? anchor(month) : anchor(month - 1);
}

export default async function run() {
  const pg = await startPostgres();
  const databaseUrl = pg.url("beta_quota");
  const servers = [];
  const start = async (env = {}) => {
    const server = await startServer({
      databaseUrl, createDatabase: !servers.length,
      env: {
        GATEWAY_FAKE_UPSTREAM: "true", LLM_PROVIDER: "opencode-go",
        BETA_INFERENCE_ENABLED: "", KILL_SWITCH: "false",
        BETA_BILLING_DAY: "30", BETA_BILLING_SECOND_UTC: "43910",
        ...env,
      },
    });
    servers.push(server);
    return server;
  };
  const db = postgres(databaseUrl, { max: 1 });
  const sql = statement => db.unsafe(statement).simple();
  const tokens = Array.from({ length: 6 }, () => randomBytes(32).toString("hex"));
  const request = async (server, user, path, body) => readJson(await fetch(server.base + path, {
    method: body ? "POST" : "GET",
    headers: { authorization: "Bearer " + tokens[user], "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
  const call = (server, user, content = "cache_no_prompt") => request(server, user, "/v1/gateway", {
    requestId: randomUUID(), idempotencyKey: randomUUID(), operation: "llm.complete",
    model: "default", maxTokens: 128,
    input: { _tag: "llm.complete", messages: [{ role: "user", content }] },
  });
  const seed = (user, amount, time) => {
    const id = randomUUID();
    return sql(`INSERT INTO usage_ledger
      (entry_id, account_id, request_id, idempotency_key, kind, reservation_id, operation,
       model, units, amount_micro_cents, reason, created_at_ms)
      VALUES ('${id}', 'twitch:${user}', '${id}', '${id}', 'reserve', '${id}',
      'llm.complete', 'deepseek-v4.1-flash', 1, ${amount}, 'beta_go', ${time})`);
  };

  try {
    const paused = await start();
    const now = Date.now();
    await sql(tokens.map((token, i) => {
      const account = i ? `twitch:${i}` : "regular";
      const hash = createHash("sha256").update(token).digest("hex");
      return `INSERT INTO accounts (id,plan,subscription_status,created_at_ms,updated_at_ms)
        VALUES ('${account}','pro','active',${now},${now});
        ${i ? `INSERT INTO beta_invites (code_hash,account_id,twitch_login,claimed_at_ms)
          VALUES ('${hash}','${account}','tester${i}',${now});` : ""}
        INSERT INTO sessions (id,account_id,token_hash,created_at_ms,expires_at_ms)
        VALUES ('${randomUUID()}','${account}','${hash}',${now},${now + 3600000});`;
    }).join("\n"));
    assert.equal((await call(paused, 1)).status, 503);
    assert.equal((await call(paused, 0)).status, 200);
    const enabled = { BETA_INFERENCE_ENABLED: "true" };
    const killed = await start({ ...enabled, KILL_SWITCH: "true" });
    assert.equal((await call(killed, 1)).status, 503);
    const a = await start(enabled);
    const b = await start(enabled);
    assert.equal((await request(a, 1, "/v1/gateway/tts/speak", {
      requestId: randomUUID(), idempotencyKey: randomUUID(), operation: "tts.speak",
      model: "fake-tts", input: { _tag: "tts.speak", text: "hello" },
    })).status, 403);
    const ambiguous = await request(a, 3, "/v2/gateway/llm/complete", {
      requestId: randomUUID(), idempotencyKey: randomUUID(), operation: "llm.complete",
      model: "default", maxTokens: 128,
      input: {
        _tag: "llm.complete", messages: [{ role: "user", content: "wrong session tag" }],
        tools: [{ name: "fixture_write", parameters: { type: "object" } }],
      },
    });
    assert.equal(ambiguous.status, 502);
    assert.equal(ambiguous.body.charged, true);
    assert.equal(ambiguous.body.retryable, false);
    const retained = (await request(a, 3, "/v1/gateway/usage")).body.spendMicroCents;
    assert(retained > 0);
    const startMs = cycleStart(new Date(now));
    await seed(1, 100000000, startMs - 1);
    assert.equal((await request(a, 1, "/v1/quota")).body.spendUsedCents, 0);
    await seed(1, 99800000, startMs);
    const race = await Promise.all([call(a, 1), call(b, 1)]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 402]);
    const usage = (await request(a, 1, "/v1/gateway/usage")).body;
    const settlement = usage.entries.find(entry => entry.kind === "settle");
    assert.equal(settlement.units, usage.entries.find(entry =>
      entry.kind === "reserve" && entry.reservationId === settlement.reservationId).units);
    for (const action of ["reserve", "settle", "refund"]) {
      assert.equal((await request(a, 1, "/v1/usage/" + action, {
        reservationId: settlement.reservationId, actualUnits: 0,
      })).status, 403);
    }
    assert.equal((await call(b, 1)).status, 402);
    const ok = await call(a, 2, "hello");
    assert.equal(ok.status, 200);
    const charged = (await request(a, 2, "/v1/gateway/usage")).body.spendMicroCents;
    assert.equal(charged, ok.body.usage.inputTokens * 30 + ok.body.usage.outputTokens * 120);
    await seed(2, 99900000 - charged, startMs);
    await seed(3, 100000000 - retained, startMs);
    const global = await Promise.all([call(a, 4), call(b, 5)]);
    assert.deepEqual(global.map(r => r.status).sort(), [200, 402]);
    assert.equal((await call(a, 5)).status, 402);
  } finally {
    await db.end();
    await Promise.all(servers.map(server => server.stop()));
    pg.stop();
  }
}