import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { after, beforeEach, describe, test } from "node:test";
import { createInstance } from "../src/goof/seed";
import { createTestPlatform, seededGoof, waitFor, type TestPlatform } from "./harness";

/**
 * Chat mode is **per instance**, not per process: a goof on air reading the real channel and
 * a goof being rehearsed against the fabricated cast run at the same time, each wired to its
 * own source. This is the property that lets a streamer build a second goof mid-broadcast
 * without pulling the first one off real chat.
 *
 * `platform.simulated` is the dry cast; `platform.twitch` stands in for the real platform
 * source (a `SimulatedChatSource` wearing the Twitch identity). An instance hears exactly one
 * of them, chosen by its persisted `chatMode`.
 */

const SPOTLIGHT = "def-spotlight";

interface SpotlightState {
  selected: { userId: string; displayName: string } | null;
}

/** Everyone the goof has in its one pool, by login. */
function joined(platform: TestPlatform, instanceId: string): string[] {
  const runtime = platform.manager.get(instanceId)!;
  return Object.values(runtime.snapshot().pool)
    .flat()
    .map((v) => v.userLogin);
}

describe("chat mode is per instance", () => {
  let dir: string;
  let platform: TestPlatform;

  beforeEach(async () => {
    // A fresh database per test: pools are durable state and would leak between them.
    if (platform) await platform.shutdown();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    dir = await mkdtemp(join(tmpdir(), `goofs-chatmode-${randomUUID().slice(0, 8)}-`));
    platform = await createTestPlatform(dir);
  });

  after(async () => {
    await platform.shutdown();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  test("an instance hears only the source its mode names", async () => {
    const dry = seededGoof(platform, SPOTLIGHT).instanceId; // seeded ('test', 'dry')
    const live = createInstance(platform.db, {
      id: "inst-spotlight-live",
      streamerId: "test-streamer",
      definitionId: SPOTLIGHT,
      version: 1,
    });
    await platform.manager.setInstancePanelMode(live, "live");

    await platform.manager.startInstance(dry);
    await platform.manager.startInstance(live);

    platform.twitch.inject("pixel_pat", "!play");
    await waitFor(() => joined(platform, live).includes("pixel_pat"), "the live goof heard Twitch");
    assert.deepEqual(joined(platform, dry), [], "the dry goof did not hear Twitch");

    platform.simulated.inject("goblin_mode_greg", "!play");
    await waitFor(
      () => joined(platform, dry).includes("goblin_mode_greg"),
      "the dry goof heard the cast"
    );
    assert.deepEqual(
      joined(platform, live),
      ["pixel_pat"],
      "the live goof did not hear the cast"
    );
  });

  test("switching a running instance re-wires its chat without restarting it", async () => {
    const id = seededGoof(platform, SPOTLIGHT).instanceId;
    await platform.manager.startInstance(id);
    const runtime = platform.manager.get(id)!;

    platform.simulated.inject("pixel_pat", "!play");
    await waitFor(() => joined(platform, id).includes("pixel_pat"), "joined via the cast");
    const versionBefore = runtime.snapshot().version;

    await platform.manager.setInstancePanelMode(id, "live");

    assert.equal(runtime.isRunning(), true, "the goof did not stop");
    assert.deepEqual(
      platform.eventsFor(id).filter((e) => e.type === "lifecycle" && e.running === false),
      [],
      "and nothing published a stop"
    );
    assert.deepEqual(joined(platform, id), ["pixel_pat"], "its pool survived the switch");
    assert.equal(
      (await platform.manager.snapshot(id)).state.version,
      versionBefore,
      "no re-publish — the goof never noticed"
    );

    // The cast can no longer reach it; the real source can.
    platform.simulated.inject("lurker_larry", "!play");
    platform.twitch.inject("queue_of_hearts", "!play");
    await waitFor(
      () => joined(platform, id).includes("queue_of_hearts"),
      "the switched goof now hears Twitch"
    );
    assert.ok(
      !joined(platform, id).includes("lurker_larry"),
      "and no longer hears the cast"
    );
  });

  test("panel mode pins chat mode; the sub-switch moves it only inside test", async () => {
    const id = seededGoof(platform, SPOTLIGHT).instanceId;

    await platform.manager.setInstancePanelMode(id, "live");
    let snap = await platform.manager.snapshot(id);
    assert.equal(snap.panelMode, "live");
    assert.equal(snap.chatMode, "live", "live panel pins the chat source to the real platform");

    await platform.manager.setInstancePanelMode(id, "test");
    snap = await platform.manager.snapshot(id);
    assert.equal(snap.chatMode, "dry", "entering test drops back to the cast");

    await platform.manager.setInstanceChatMode(id, "live");
    snap = await platform.manager.snapshot(id);
    assert.equal(snap.panelMode, "test", "the sub-switch does not leave the test surface");
    assert.equal(snap.chatMode, "live", "but it can raise the real channel from inside it");
  });

  test("the cast does not fill a pool on a live instance", async () => {
    const dry = seededGoof(platform, SPOTLIGHT).instanceId;
    const live = createInstance(platform.db, {
      id: "inst-spotlight-live",
      streamerId: "test-streamer",
      definitionId: SPOTLIGHT,
      version: 1,
    });
    await platform.manager.setInstancePanelMode(live, "live");
    await platform.manager.startInstance(dry);
    await platform.manager.startInstance(live);

    assert.deepEqual(
      platform.manager.poolCommands(),
      ["!play"],
      "the dry goof's command is what the cast opts into"
    );

    await platform.manager.setInstancePanelMode(dry, "live");
    assert.deepEqual(
      platform.manager.poolCommands(),
      [],
      "with nothing on the cast, it has nothing to join"
    );
  });

  test("mode survives a runtime restart", async () => {
    // A non-contract instance: the seed pins the contract goofs' modes on every boot, which is
    // its own tested behaviour — this is about an ordinary install persisting a deliberate switch.
    const id = createInstance(platform.db, {
      id: "inst-spotlight-persist",
      streamerId: "test-streamer",
      definitionId: SPOTLIGHT,
      version: 1,
    });
    await platform.manager.setInstancePanelMode(id, "live");
    await platform.manager.startInstance(id);
    await platform.shutdown();

    platform = await createTestPlatform(dir);
    await platform.manager.bootRunning();

    const snap = await platform.manager.snapshot(id);
    assert.equal(snap.running, true, "it resumed");
    assert.equal(snap.panelMode, "live");
    assert.equal(snap.chatMode, "live", "and came back on the same chat source");

    platform.twitch.inject("pixel_pat", "!play");
    await waitFor(
      () => joined(platform, id).includes("pixel_pat"),
      "the resumed goof is wired to Twitch, not the cast"
    );
  });
});
