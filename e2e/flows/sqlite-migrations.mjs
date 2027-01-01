import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startDesktop } from "../lib/desktop.mjs";
import { expectRpcError, tempDir } from "../lib/util.mjs";
import { conversation } from "./creation-brief.mjs";
import { writeScripts } from "./creation-flow.mjs";

const shipped = readFileSync(new URL("../fixtures/sqlite-migrations/v0.3.6.sql", import.meta.url), "utf8");
const latest = 4;
const legacyColumns = `
  ALTER TABLE sessions DROP COLUMN goof_id;
  ALTER TABLE session_messages DROP COLUMN calls_json;
  ALTER TABLE session_messages DROP COLUMN call_id;
`;
const baseline = `
  ALTER TABLE session_messages DROP COLUMN calls_json;
  ALTER TABLE session_messages DROP COLUMN call_id;
  DROP TABLE session_routes;
  DROP TABLE agent_steps;
  DROP TABLE creation_jobs;
  DROP TABLE creation_events;
  DROP TABLE goof_contracts;
  PRAGMA user_version=1;
`;

function database(profile, fn) {
  mkdirSync(profile, { recursive: true });
  const db = new DatabaseSync(join(profile, "goofs.db"));
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function snapshot(profile) {
  return database(profile, db => {
    const schema = db.prepare("SELECT name, type, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all();
    const rows = {};
    for (const { name, type } of schema) {
      if (type !== "table") continue;
      const where = name === "settings" ? " WHERE key='fixture.theme'" : "";
      rows[name] = db.prepare(`SELECT * FROM "${name}"${where}`).all();
    }
    return { version: db.prepare("PRAGMA user_version").get().user_version, schema, rows };
  });
}

async function start(profile, populated) {
  const desktop = await startDesktop({ profile, keepProfile: true });
  try {
    if (populated) {
      const meter = await desktop.rpc("instances.get", { instanceId: "meter" });
      assert.equal(meter.goofId, "my-meter");
      assert.equal(meter.state.meter, 37);
      assert.equal(meter.rev, 8);
    }
  } finally {
    await desktop.close();
  }
}

async function upgrade(profile, sql) {
  if (sql) database(profile, db => db.exec(sql));
  const populated = existsSync(join(profile, "goofs.db"));
  const before = populated ? snapshot(profile) : { rows: {} };
  await start(profile, populated);
  const after = snapshot(profile);
  assert.equal(after.version, latest);
  for (const [table, rows] of Object.entries(before.rows)) {
    if (!rows.length) continue;
    if (table === "sessions") rows[0].goof_id ??= null;
    if (table === "session_messages") {
      rows[0].calls_json ??= null;
      rows[0].call_id ??= null;
    }
    assert.deepEqual(after.rows[table], rows, table);
  }
  await start(profile, populated);
  assert.deepEqual(snapshot(profile), after);
  return after;
}

async function checkControlsAfterUpgrade(profile) {
  const instanceId = "after-upgrade";
  const first = await startDesktop({ profile, keepProfile: true });
  try {
    await first.rpc("instances.create", { goofId: "chat-chaos-meter", id: instanceId });
    await first.rpc("instances.start", { instanceId });
    await first.rpc("instances.controls.set", { instanceId, controlId: "threshold", value: 83 });
    await first.rpc("instances.stop", { instanceId });
  } finally { await first.close(); }
  const next = await startDesktop({ profile, keepProfile: true });
  try {
    const run = await next.rpc("instances.start", { instanceId });
    assert.equal(run.controls.threshold, 83);
    assert.equal(run.state.threshold, 83);
    assert.equal((await next.rpc("instances.get", { instanceId: "meter" })).state.meter, 37);
  } finally { await next.close(); }
}

async function checkSavedCreation(profile) {
  const request = { description: "My old chat counter", platforms: ["twitch"] };
  const items = [{ id: "item-1", text: "Each chat message adds one.", outward: false }];
  const contract = { ...request, id: "saved-contract", revision: 1, items };
  const review = [
    { role: "user", text: request.description },
    { role: "assistant", text: "Show the total on stream?", choices: ["Keep it private", "Show it"] },
  ];
  database(profile, db => {
    db.exec(shipped + legacyColumns);
    const insert = db.prepare(`INSERT INTO creation_jobs
      (id,draft_id,stage,contract_revision,request_json,contract_json,result_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,101,102)`);
    insert.run("old-review", "draft-1", "awaiting_contract", 1, JSON.stringify(request),
      JSON.stringify(contract), JSON.stringify({ outcome: "clarify", review }));
    insert.run("old-turn", "draft-2", "interpreting", 0, JSON.stringify(request), null,
      JSON.stringify({ review: [...review, { role: "user", text: "Show it" }] }));
    db.exec("INSERT INTO creation_events VALUES ('old-turn',1,'job_created','{}',101)");
  });
  const env = writeScripts(profile, {
    conversation: [{ question: "What do you have in mind?" }],
    interpret: [{ outcome: "contract", items, expectPrompt: ["Show it", request.description] }],
  });
  const read = (d, jobId) => d.rpc("creation.get", { jobId });
  const loaded = await startDesktop({ profile, keepProfile: true, env });
  try {
    const waiting = await read(loaded, "old-review");
    assert.equal(waiting.conversation, undefined);
    assert.deepEqual(waiting.result.review, review);
    assert.equal(waiting.updatedAt, 102);
    assert.equal(waiting.contract.items[0].example, undefined);
    await expectRpcError(loaded.rpc("creation.approve", { jobId: waiting.id }), "invalid_state");
    const interrupted = await read(loaded, "old-turn");
    assert.equal(interrupted.stage, "interrupted");
    assert.equal(interrupted.result.interruptedStage, "interpreting");
  } finally { await loaded.close(); }
  const restarted = await startDesktop({ profile, keepProfile: true, env });
  try {
    assert.equal((await read(restarted, "old-review")).stage, "awaiting_contract");
    await restarted.rpc("creation.resume", { jobId: "old-turn" });
    const c = conversation(restarted);
    const restored = await c.settled("old-turn");
    assert.equal(restored.stage, "awaiting_contract", JSON.stringify(restored.error));
    assert.equal(restored.conversation, undefined);
    assert.equal(restored.contract.items[0].text, items[0].text);
    const { events } = await restarted.rpc("creation.events", { jobId: restored.id });
    assert.deepEqual(events.filter(e => ["job_created", "interrupted", "resumed", "contract_ready"].includes(e.kind))
      .map(e => e.kind), ["job_created", "interrupted", "resumed", "contract_ready"]);
    const fresh = await c.start("Make me a goof");
    assert.equal(fresh.conversation, "briefV1");
    assert.equal(fresh.stage, "brainstorming");
    assert.equal((await restarted.rpc("instances.get", { instanceId: "meter" })).state.meter, 37);
  } finally { await restarted.close(); }
}

async function refuses(profile, sql, reason) {
  database(profile, db => db.exec(shipped + sql));
  const before = snapshot(profile);
  await assert.rejects(() => start(profile, false), reason);
  assert.deepEqual(snapshot(profile), before);
}

export default async function run() {
  const root = tempDir("goofs-sqlite-");
  try {
    const fresh = await upgrade(join(root, "fresh"));
    const adopted = await upgrade(join(root, "shipped"), shipped);
    assert.deepEqual(Object.keys(fresh.rows), Object.keys(adopted.rows));
    await upgrade(join(root, "legacy"), shipped + legacyColumns);
    await upgrade(join(root, "skipped"), shipped + baseline);
    await checkControlsAfterUpgrade(join(root, "skipped"));
    await checkSavedCreation(join(root, "saved-creation"));
    await refuses(join(root, "newer"), "PRAGMA user_version=999;", /unsupported SQLite profile version 999/);
    await refuses(join(root, "partial"), legacyColumns + "DROP TABLE durable_state;", /missing durable_state/);
    await refuses(join(root, "malformed"), "ALTER TABLE consents DROP COLUMN digest; PRAGMA user_version=4;", /definition of consents/);

    const retry = join(root, "retry");
    await refuses(retry, baseline + "CREATE TABLE agent_steps (broken TEXT);", /SQLite migration 3 failed.*agent_steps/s);
    database(retry, db => db.exec("DROP TABLE agent_steps;"));
    await upgrade(retry);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
