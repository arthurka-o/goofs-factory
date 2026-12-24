import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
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
  const service = 6;
  const accountId = i => i === service ? "service:release-notes" : i ? `twitch:${i}` : "regular";
  const tokens = Array.from({ length: 7 }, () => randomBytes(32).toString("hex"));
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
      VALUES ('${id}', '${accountId(user)}', '${id}', '${id}', 'reserve', '${id}',
      'llm.complete', 'deepseek-v4.1-flash', 1, ${amount}, 'beta_go', ${time})`);
  };

  try {
    const paused = await start();
    const now = Date.now();
    await sql(tokens.map((token, i) => {
      const account = accountId(i);
      const hash = createHash("sha256").update(token).digest("hex");
      return `INSERT INTO accounts (id,plan,subscription_status,created_at_ms,updated_at_ms)
        VALUES ('${account}','pro','active',${now},${now});
        ${account.startsWith("twitch:") ? `INSERT INTO beta_invites (code_hash,account_id,twitch_login,claimed_at_ms)
          VALUES ('${hash}','${account}','tester${i}',${now});` : ""}
        INSERT INTO sessions (id,account_id,token_hash,created_at_ms,expires_at_ms)
        VALUES ('${randomUUID()}','${account}','${hash}',${now},${now + 3600000});`;
    }).join("\n"));
    assert.equal((await call(paused, 1)).status, 503);
    assert.equal((await call(paused, 0)).status, 200);
    const enabled = { BETA_INFERENCE_ENABLED: "true" };
    const short = await start({ ...enabled, GATEWAY_UPSTREAM_TIMEOUT_MS: "150" });
    await sql(`CREATE FUNCTION delay_reserve() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.kind = 'reserve' THEN PERFORM pg_sleep(0.35); END IF;
        RETURN NEW;
      END $$`);
    for (const timing of ["INITIALLY IMMEDIATE", "INITIALLY DEFERRED"]) {
      await sql(`CREATE CONSTRAINT TRIGGER delay_admission AFTER INSERT ON usage_ledger
        DEFERRABLE ${timing} FOR EACH ROW EXECUTE FUNCTION delay_reserve()`);
      const expired = await call(short, 5);
      await sql("DROP TRIGGER delay_admission ON usage_ledger");
      assert.equal(expired.body.charged, false, "expired before dispatch remains uncharged");
      assert.equal(expired.status, 503, "an expired reservation cannot start inference");
      const entries = await db`SELECT kind, units FROM usage_ledger WHERE account_id = 'twitch:5' ORDER BY kind`;
      if (timing === "INITIALLY IMMEDIATE") {
        assert.equal(entries.length, 0, "expired admission rolls back before commit");
      } else {
        assert.deepEqual(entries.map(row => row.kind), ["refund", "reserve", "settle"]);
        assert.equal(Number(entries[2].units), 0, "a late commit without dispatch consumes no quota");
      }
    }
    const killed = await start({ ...enabled, KILL_SWITCH: "true" });
    assert.equal((await call(killed, 1)).status, 503);
    const diagnostics = join(pg.root, "diagnostics");
    const a = await start({ ...enabled, GOOFS_SERVER_DIAGNOSTICS_DIR: diagnostics, GOOFS_DIAGNOSTICS: "1" });
    const b = await start(enabled);
    assert.equal((await request(a, 1, "/v1/gateway/tts/speak", {
      requestId: randomUUID(), idempotencyKey: randomUUID(), operation: "tts.speak",
      model: "fake-tts", input: { _tag: "tts.speak", text: "hello" },
    })).status, 403);
    const path = "/v1/account?dailyTokens=true";
    const daily = async (server, user) => {
      const result = await request(server, user, path);
      assert.equal(result.status, 200);
      assert.deepEqual(Object.keys(result.body), ["dailyTokens"]);
      return result.body.dailyTokens;
    };
    const spend = async user => (await request(a, user, "/v1/gateway/usage")).body.spendMicroCents;
    const midnight = now - now % 86400000;
    await seed(3, 0, midnight - 1);
    await seed(3, 0, midnight);
    assert.equal((await request(a, 0, path)).status, 403);
    assert.deepEqual(await daily(a, 3), {
      used: 1, limit: 2000000, sharedUsed: 1, sharedLimit: 8000000, resetsAtMs: midnight + 86400000,
    });
    const requestId = randomUUID();
    const tag = createHash("sha256").update(`twitch:3\n${requestId}`).digest("hex");
    const tool = {
      requestId, idempotencyKey: randomUUID(), operation: "llm.complete", model: "default", maxTokens: 2048,
      input: {
        _tag: "llm.complete", messages: [{ role: "user", content: tag }],
        tools: [{ name: "fixture_write", parameters: { type: "object" } }],
      },
    };
    const invoke = body => request(a, 3, "/v2/gateway/llm/complete", body);
    assert.equal((await invoke(tool)).body.output.toolCalls[0].name, "fixture_write");
    assert.equal((await daily(b, 3)).used, 121, "cached prompt and tool output count once");
    assert.equal((await invoke(tool)).status, 200);
    assert.equal((await daily(a, 3)).used, 121, "replay avoids another upstream call");
    assert.equal((await invoke({ ...tool, idempotencyKey: randomUUID() })).status, 200);
    assert.equal((await daily(a, 3)).used, 241, "another upstream attempt counts");

    await sql("UPDATE beta_daily_limits SET user_limit = 0");
    assert.equal((await call(b, 3)).status, 402);
    await sql("INSERT INTO beta_daily_overrides (account_id, token_limit) VALUES ('twitch:3', 7000)");
    assert.equal((await daily(a, 3)).limit, 7000);
    assert.equal((await daily(b, 2)).limit, 0);
    const personal = await Promise.all([call(a, 3), call(b, 3)]);
    assert.deepEqual(personal.map(r => r.status).sort(), [200, 402]);
    const held = (await daily(a, 3)).used;
    assert(held > 4096);
    await sql(`DELETE FROM beta_daily_overrides;
      UPDATE beta_daily_limits SET user_limit = DEFAULT, shared_limit = ${held + 7000}`);
    const shared = await Promise.all([call(a, 2), call(b, 3)]);
    assert.deepEqual(shared.map(r => r.status).sort(), [200, 402]);
    assert.equal((await call(a, 4)).status, 402);
    assert.equal((await daily(b, 4)).sharedLimit, held + 7000);
    const notes = (content = "Public PR notes") => ({
      requestId: randomUUID(), idempotencyKey: randomUUID(), operation: "llm.complete",
      model: "default", maxTokens: 4096,
      input: { _tag: "llm.complete", messages: [{ role: "system", content: "Translate" }, { role: "user", content }] },
    });
    const translate = (server, body = notes()) => request(server, service, "/v2/gateway/llm/complete", body);
    for (const route of ["/v1/account", "/v1/auth/session", "/v1/gateway/usage", "/v1/quota"]) {
      assert.equal((await request(a, service, route)).status, 401, route);
    }
    for (const route of ["/v1/gateway", "/v1/gateway/llm/complete", "/v1/gateway/tts/speak"]) {
      assert.equal((await request(a, service, route, notes())).status, 401, route);
    }
    assert.equal((await translate(paused)).status, 503);
    assert.equal((await translate(killed)).status, 503);
    assert.equal((await translate(a)).status, 402, "shared daily cap");
    await sql("UPDATE beta_daily_limits SET shared_limit = DEFAULT");
    const translation = notes();
    const { input } = translation;
    for (const patch of [
      { maxTokens: 4097 }, { maxTokens: undefined },
      { input: { ...input, tools: tool.input.tools } },
      { input: { ...input, messages: input.messages.slice(1) } },
      { input: { ...input, messages: [input.messages[0], { role: "assistant", content: "hello" }] } },
      { input: { ...input, messages: [input.messages[0], { ...input.messages[1], toolCallId: "x" }] } },
    ]) {
      assert.equal((await translate(a, { ...translation, ...patch })).status, 400);
    }
    const tester = await daily(a, 4);
    const translated = await translate(a, translation);
    assert.equal(translated.status, 200);
    assert.match(translated.body.output.text, /fake completion/);
    const { inputTokens, outputTokens } = translated.body.usage;
    assert.equal((await translate(a, translation)).status, 200);
    assert.deepEqual(await daily(b, 4), {
      ...tester, sharedUsed: tester.sharedUsed + inputTokens + outputTokens,
    });
    assert.equal((await translate(b, notes("cache_no_prompt"))).status, 200);
    assert((await daily(a, 4)).sharedUsed > tester.sharedUsed + 8192);
    assert.equal((await translate(a, notes("x".repeat(50000)))).status, 402, "service daily cap");
    const beforeFailure = (await daily(a, 3)).used;
    const beforeSpend = await spend(3);
    const rejected = await invoke({
      requestId: randomUUID(), idempotencyKey: randomUUID(), operation: "llm.complete",
      model: "default", maxTokens: 128,
      input: {
        _tag: "llm.complete", messages: [{ role: "user", content: "wrong session tag" }],
        tools: [{ name: "fixture_write", parameters: { type: "object" } }],
      },
    });
    assert.equal(rejected.status, 502);
    assert.equal(rejected.body.charged, true);
    assert.equal(rejected.body.retryable, false);
    const beforeRetry = await spend(3);
    assert(beforeRetry > beforeSpend);
    const failedCall = {
      requestId: randomUUID(), idempotencyKey: randomUUID(), operation: "llm.complete",
      model: "default", maxTokens: 128,
      input: { _tag: "llm.complete", messages: [{ role: "user", content: "fixture_vendor_500" }] },
    };
    const ambiguous = await invoke(failedCall);
    assert.equal(ambiguous.status, 502);
    assert.equal(ambiguous.body.charged, true);
    assert.equal(ambiguous.body.retryable, false);
    const { logRef, charged: kept, retryable } = ambiguous.body;
    assert(logRef);
    const errors = readdirSync(diagnostics)
      .filter(name => /^events-\d+\.jsonl$/.test(name))
      .flatMap(name => readFileSync(join(diagnostics, name), "utf8").trim().split("\n").map(line => JSON.parse(line)))
      .filter(row => row.event === "gateway.error" && row.logRef === logRef);
    assert.equal(errors.length, 1);
    const [error] = errors;
    assert.equal(error.requestId, failedCall.requestId);
    assert.equal(error.upstreamStatus, 500);
    assert.equal(error.status, ambiguous.status);
    assert.equal(error.charged, kept);
    assert.equal(error.retryable, retryable);
    const replay = await request(b, 3, "/v2/gateway/llm/complete", failedCall);
    assert.equal(replay.status, 409);
    assert.equal(replay.body.logRef, logRef);
    const entries = await db`SELECT kind, amount_micro_cents::int AS amount
      FROM usage_ledger WHERE reservation_id = ${logRef} ORDER BY kind`;
    assert.deepEqual(entries.map(row => row.kind), ["reserve", "settle"]);
    assert.equal(entries[0].amount, entries[1].amount);
    const retained = await spend(3);
    assert.equal(retained - beforeRetry, entries[0].amount);
    assert(retained > beforeRetry);
    assert((await daily(b, 3)).used > beforeFailure + 4096);
    const startMs = cycleStart(new Date(now));
    const [cost] = await db`SELECT sum(amount_micro_cents)::int AS spent FROM usage_ledger
      WHERE account_id = ${accountId(service)} AND kind = 'settle'`;
    assert(cost.spent > 4096 * 120);
    await seed(service, 20000000 - cost.spent, startMs);
    assert.equal((await translate(b)).status, 402, "service monthly cap");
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
    const beforeOk = await spend(2);
    const ok = await call(a, 2, "hello");
    assert.equal(ok.status, 200);
    const charged = await spend(2);
    assert.equal(charged - beforeOk, ok.body.usage.inputTokens * 30 + ok.body.usage.outputTokens * 120);
    await seed(2, 99900000 - 20000000 - charged, startMs);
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