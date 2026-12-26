import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { startDesktop } from "../lib/desktop.mjs";
import { sha256Hex, tempDir } from "../lib/util.mjs";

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
      const where = name === "settings" ? ` WHERE key IN (
        'fixture.theme', 'ui.language', 'goof.install.saved-meter', 'panel.active.saved-meter',
        'instance.boot.early', 'instance.boot.late', 'goof.instance-contract.early', 'goof.instance-contract.late'
      ) ORDER BY key` : "";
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

async function upgradeShipped(profile) {
  const fixture = fileURLToPath(new URL("../fixtures/sqlite-migrations/v0.3.6/", import.meta.url));
  const goofId = "saved-meter";
  const source = join(fixture, goofId);
  const dir = join(profile, "workspace", "goofs", goofId);
  cpSync(source, dir, { recursive: true });
  const panel = join(dir, "panel.json");
  // An identical rewrite is still a rebuild.
  utimesSync(panel, 1, 1);
  const originalTime = statSync(panel).mtimeMs;
  const checkFiles = () => {
    assert.deepEqual(readdirSync(dir).sort(), readdirSync(source).sort());
    for (const name of readdirSync(source)) {
      assert.deepEqual(readFileSync(join(dir, name)), readFileSync(join(source, name)), name);
    }
  };
  database(profile, db => db.exec(shipped + readFileSync(join(fixture, "rows.sql"), "utf8")));
  const before = snapshot(profile);
  assert.equal(before.version, 0);
  const settings = Object.fromEntries(before.rows.settings.map(row => [row.key, row.value]));
  assert.equal(settings["ui.language"], "ru");
  // Both runs pin the same shipped viewer. Rebuilding with today's compiler changes its digest.
  const view = gunzipSync(readFileSync(join(fixture, "view.js.gz")), { maxOutputLength: 512 * 1024 });
  const savedRuns = [["early", 17], ["late", 29]];
  for (const [id] of savedRuns) {
    assert.equal(sha256Hex(view), JSON.parse(settings["instance.boot." + id]).viewHash);
    const run = join(profile, "instances", id);
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, "view.js"), view);
  }
  const install = JSON.parse(settings["goof.install.saved-meter"]);
  assert.equal(install.enabled, true);
  assert.deepEqual(install.capabilities, install.requiredCapabilities);
  const grants = before.rows.consents.filter(row => row.subject_id === goofId);
  assert.equal(grants.length, 3);
  assert(grants.every(row => row.digest === install.packageDigest && row.effect === "allow"));
  const after = await upgrade(profile);
  checkFiles();
  assert.equal(statSync(panel).mtimeMs, originalTime);
  console.log(`v0.3.6: adopted unversioned SQLite at schema ${after.version}; restart reused the compiled panel`);

  async function checkReset(desktop, instanceId, otherId, otherMeter) {
    const other = await desktop.rpc("instances.get", { instanceId: otherId });
    assert.equal(other.state.meter, otherMeter);
    // Starting a run drains pending actions, so dispatch only after the target resumes.
    const action = await desktop.rpc("panel.dispatch", { panelId: goofId, actionId: "action.reset" });
    assert.equal(action.queued, true);
    const drained = await desktop.rpc("panel.drainActions", { panelId: goofId });
    assert.deepEqual(drained.errors, []);
    assert.equal(drained.applied, 1);
    assert.deepEqual(drained.actions, ["action.reset"]);
    const reset = await desktop.rpc("instances.state", { instanceId });
    assert.equal(reset.controls.reset, true);
    assert.equal(reset.state.meter, 0);
    assert.deepEqual(await desktop.rpc("instances.get", { instanceId: otherId }), other);
  }

  const desktop = await startDesktop({ profile, keepProfile: true });
  try {
    const listed = (await desktop.rpc("goofs.list")).goofs.find(g => g.id === goofId);
    assert.equal(listed.origin, "workspace");
    assert.equal(listed.treeSha256, install.treeSha256);
    for (const [instanceId, meter] of savedRuns) {
      const saved = await desktop.rpc("instances.get", { instanceId });
      assert.equal(saved.goofId, goofId);
      assert.equal(saved.name, `Meter ${instanceId}`);
      assert.equal(saved.status, "stopped");
      assert.equal(saved.rev, 3);
      assert.equal(saved.state.meter, meter);
      const resumed = await desktop.rpc("instances.start", { instanceId });
      assert.equal(resumed.state.meter, meter);
      assert.deepEqual(readFileSync(join(profile, "instances", instanceId, "view.js")), view);
      if (instanceId === "late") await checkReset(desktop, instanceId, "early", 17);
      await desktop.rpc("instances.stop", { instanceId });
    }
  } finally { await desktop.close(); }
  checkFiles();
  assert.equal(statSync(panel).mtimeMs, originalTime);

  rmSync(panel);
  await start(profile, true);
  checkFiles();
  const rebuilt = await startDesktop({ profile, keepProfile: true });
  try {
    const resumed = await rebuilt.rpc("instances.start", { instanceId: "early" });
    assert.equal(resumed.state.meter, 17);
    await checkReset(rebuilt, "early", "late", 0);
    await rebuilt.rpc("instances.stop", { instanceId: "early" });
  } finally { await rebuilt.close(); }
  console.log("v0.3.6: rebuilt missing panel from saved source; compiled bytes match");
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
    const adopted = await upgradeShipped(join(root, "shipped"));
    assert.deepEqual(Object.keys(fresh.rows), Object.keys(adopted.rows));
    await upgrade(join(root, "legacy"), shipped + legacyColumns);
    await upgrade(join(root, "skipped"), shipped + baseline);
    await checkControlsAfterUpgrade(join(root, "skipped"));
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
