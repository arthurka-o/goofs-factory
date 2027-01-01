import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { startPostgres } from "../lib/postgres.mjs";
import { startServer } from "../lib/server.mjs";
import { sha256Hex } from "../lib/util.mjs";

// Pin the unversioned DDL from 800758a6 and fd15f09f/3ed87a03 (v0.3.5–6) without a second schema copy.
const ddl = ["001_core", "002_invites", "003_limits", "004_reports"].map((name) =>
  readFileSync(new URL(`../../apps/server/src/db/${name}.sql`, import.meta.url), "utf8").replaceAll("\r\n", "\n"));

async function populate(db, shipped) {
  const schema = shipped ? ddl.join("") : ddl[0];
  assert.equal(sha256Hex(schema), shipped
    ? "2f59c58d43115d7d39d2331544faa5153b2852e0dd2c33af99917d24dbf2d334"
    : "d643a97e1c91fa93f2e50cb93e7f33a2cdbc6c8cfd9b1244aeb482f007caad53");
  await db.unsafe(schema);
  const now = Date.now();
  await db`INSERT INTO accounts (id, email, plan, created_at_ms, updated_at_ms)
    VALUES ('twitch:1', 'user@example.test', 'pro', ${now}, ${now})`;
  await db`INSERT INTO sessions VALUES ('session', 'twitch:1', 'hash', ${now}, ${now + 3600000}, NULL)`;
  await db`INSERT INTO usage_ledger
    (entry_id, account_id, request_id, idempotency_key, kind, operation, model, units, amount_micro_cents, created_at_ms)
    VALUES ('entry', 'twitch:1', 'request', 'key', 'reserve', 'llm.complete', 'model', 21, 17, ${now})`;
  await db`INSERT INTO update_releases VALUES
    ('beta', 1, 'release', ${now}, '[]', 'signature', ${now}),
    ('stable', 1, 'stable-release', ${now}, '[]', 'signature', ${now})`;
  await db`ALTER TABLE accounts ADD CONSTRAINT fixture_limit CHECK (id <> 'blocked')`;
  if (shipped) {
    await db`INSERT INTO beta_invites VALUES (repeat('a',64), 'twitch:1', 'tester', ${now}, NULL)`;
    await db`UPDATE beta_daily_limits SET user_limit = 123, shared_limit = 456`;
    await db`INSERT INTO beta_daily_overrides VALUES ('twitch:1', 42)`;
    await db`INSERT INTO beta_reports (account_id, report_id, kind, message, created_at_ms)
      VALUES ('twitch:1', '00000000-0000-4000-8000-000000000001', 'feedback', 'example', ${now})`;
  }
}

async function snapshot(db, shipped) {
  const tables = ["accounts", "sessions", "usage_ledger", "update_releases"];
  if (shipped) tables.push("beta_invites", "beta_daily_limits", "beta_daily_overrides", "beta_reports");
  return Promise.all(tables.map(table => table === "accounts"
    ? db`SELECT * FROM accounts WHERE id = 'twitch:1'`.values()
    : table === "beta_reports"
      ? db`SELECT account_id, report_id, kind, message, screenshot_png, diagnostics, created_at_ms FROM beta_reports ORDER BY 1`.values()
      : db`SELECT * FROM ${db(table)} ORDER BY 1`.values()));
}

async function boot(databaseUrl) {
  const server = await startServer({ databaseUrl, createDatabase: false, env: { RUST_LOG: "error" } });
  await server.stop();
}

async function exercise(db, url, scenario) {
  const shipped = scenario === "shipped";
  if (scenario !== "fresh") await populate(db, shipped);
  const before = scenario === "fresh" ? null : await snapshot(db, shipped);
  if (scenario === "legacy") {
    await db`CREATE TABLE beta_reports (sentinel TEXT)`;
    await assert.rejects(boot(url), /exited before ready: 1.*migration 4 failed.*restart/s);
    const [state] = await db`SELECT to_regclass('goofs_schema_migrations') AS history,
      to_regclass('beta_invites') AS invites, to_regclass('beta_daily_limits') AS limits`;
    assert.deepEqual({ ...state }, { history: null, invites: null, limits: null });
    assert.deepEqual(await snapshot(db, false), before);
    await db`DROP TABLE beta_reports`;
  }
  if (shipped) {
    await db`ALTER TABLE beta_reports ADD COLUMN rating TEXT`;
    await assert.rejects(boot(url), /migration 5 failed.*restart/s);
    assert.deepEqual(await snapshot(db, true), before);
    await db`ALTER TABLE beta_reports DROP COLUMN rating`;
  }

  await boot(url);
  const history = () => db`SELECT version, applied_at FROM goofs_schema_migrations ORDER BY version`.values();
  const applied = await history();
  assert.equal((await db`SELECT 1 FROM beta_reports WHERE rating IS NOT NULL`).length, 0);
  assert.deepEqual(applied.map(([version]) => version), [1, 2, 3, 4, 5]);
  const [limits] = await db`SELECT user_limit::int, shared_limit::int FROM beta_daily_limits`;
  assert.equal(limits.user_limit, shipped ? 123 : 2000000);
  assert.equal(limits.shared_limit, shipped ? 456 : 8000000);
  await db`SELECT account_id FROM beta_reports LIMIT 0`;
  await db`SELECT twitch_login FROM beta_invites LIMIT 0`;
  if (before) assert.deepEqual(await snapshot(db, shipped), before);

  const triggers = () => db`SELECT oid, tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY oid`.values();
  const installed = await triggers();
  await boot(url);
  assert.deepEqual(await history(), applied);
  assert.deepEqual(await triggers(), installed);
  if (before) {
    assert.deepEqual(await snapshot(db, shipped), before);
    await assert.rejects(db`UPDATE usage_ledger SET units = 0`, /append-only/);
    await assert.rejects(db`DELETE FROM usage_ledger`, /append-only/);
    await assert.rejects(db`DELETE FROM update_releases`, /append-only/);
    await assert.rejects(db`INSERT INTO accounts (id, created_at_ms, updated_at_ms) VALUES ('blocked', 1, 1)`, /fixture_limit/);
    await assert.rejects(db`UPDATE accounts SET plan = 'invalid'`, /accounts_plan_check/);
  }
  if (scenario === "fresh") {
    await db`DELETE FROM goofs_schema_migrations WHERE version > 1`;
    await db`DROP TABLE beta_reports, beta_daily_overrides, beta_daily_limits, beta_invites`;
    await Promise.all([boot(url), boot(url)]);
    const upgraded = await history();
    assert.deepEqual(upgraded[0], applied[0]);
    assert.deepEqual(upgraded.map(([version]) => version), [1, 2, 3, 4, 5]);
    assert.deepEqual(await triggers(), installed);
    await db`SELECT account_id FROM beta_reports LIMIT 0`;
    await db`SELECT user_limit FROM beta_daily_limits`;
    await db`SELECT twitch_login FROM beta_invites LIMIT 0`;
  }
  if (shipped) {
    await db`DELETE FROM goofs_schema_migrations WHERE version = 2`;
    await assert.rejects(boot(url), /missing PostgreSQL migration 2/s);
    assert.deepEqual(await snapshot(db, true), before);
    await db`INSERT INTO goofs_schema_migrations (version) VALUES (2)`;
    await db`INSERT INTO goofs_schema_migrations (version) VALUES (999)`;
    const newer = await history();
    await assert.rejects(boot(url), /exited before ready: 1.*version 999.*upgrade the server/s);
    assert.deepEqual(await history(), newer);
    assert.deepEqual(await snapshot(db, true), before);
    assert.deepEqual(await triggers(), installed);
  }
}

export default async function run() {
  const pg = await startPostgres();
  const admin = postgres(pg.url("postgres"), { max: 1 });
  try {
    for (const name of ["fresh", "legacy", "shipped"]) {
      await admin`CREATE DATABASE ${admin(name)}`;
      const db = postgres(pg.url(name), { max: 1, onnotice: () => {} });
      try {
        await exercise(db, pg.url(name), name);
      } finally {
        await db.end();
      }
    }
  } finally {
    await admin.end();
    pg.stop();
  }
}
