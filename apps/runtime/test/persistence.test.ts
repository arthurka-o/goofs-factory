import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { goofInstances } from "@goofs/db";
import { createTestPlatform, seededGoof, type TestPlatform } from "./harness";
import { InstancePersistence } from "../src/goof/persistence";

/**
 * Long enough that the timer cannot fire during a test.
 *
 * A window short enough to wait out is a window a loaded machine can cross between the last
 * `update()` and the assertion below it — which would report a coalescing bug that is not
 * there. Nothing here needs the timer to fire: what is being asserted is that writes wait for
 * `flush()`, and `flush()` is called explicitly.
 */
const COALESCE_MS = 30_000;

describe("durable instance state routes through one writer", () => {
  let dir: string;
  let platform: TestPlatform;
  let instanceId: string;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-persistence-"));
    platform = await createTestPlatform(dir);
    instanceId = seededGoof(platform, "def-bingo").instanceId;
  });

  after(async () => {
    await platform.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  const open = () => new InstancePersistence(platform.db, instanceId, COALESCE_MS);

  const instanceRow = () =>
    platform.db.select().from(goofInstances).where(eq(goofInstances.id, instanceId)).limit(1).all()[0];

  /**
   * The reason snapshot fields are coalesced at all: a goof publishing per chat message must
   * not become a disk write per chat message.
   */
  test("goof-driven fields coalesce rather than writing per change", async () => {
    const durable = open();

    for (let i = 1; i <= 5; i++) durable.update({ version: i, data: { tick: i } });

    assert.equal(
      durable.loadSnapshot()?.version ?? 0,
      0,
      "five publishes in one interval must not have reached disk yet"
    );

    durable.flush();
    const written = durable.loadSnapshot();
    assert.equal(written?.version, 5, "the coalesced write lands once, with the latest value");
    assert.deepEqual(written?.data, { tick: 5 });

    durable.dispose();
  });

  /**
   * And the reason instance-row fields are not: the web app reads them off the row from a
   * different process, so a coalescing window is a window where it reads a stale value.
   */
  test("human-driven fields the web app reads are written through immediately", () => {
    const durable = open();

    durable.update({ controlValues: { size: 7 } });
    assert.deepEqual(
      instanceRow().controlValues,
      { size: 7 },
      "no flush should be needed for a value another process reads"
    );

    const binding = { provider: "test", voiceId: "voice-a" };
    durable.update({ voiceBindings: { spotlight: binding } });
    assert.deepEqual(instanceRow().voiceBindings, { spotlight: binding });

    durable.update({ running: true });
    assert.equal(instanceRow().running, true);

    durable.dispose();
  });

  /** Boot resumes whatever `running` says, so a stop that never reached disk comes back up. */
  test("a stop is durable without waiting for a flush", () => {
    const durable = open();

    durable.update({ running: true });
    durable.update({ running: false });

    assert.equal(instanceRow().running, false);
    durable.dispose();
  });

  /**
   * The guard the whole design rests on. Extending DurablePatch without saying where the field
   * goes must fail loudly — silently dropping a durable write is precisely the bug that
   * per-primitive persistence wiring produces.
   */
  test("a field with no declared target throws instead of being dropped", () => {
    const durable = open();

    assert.throws(
      () => durable.update({ somethingNew: 1 } as never),
      /No persistence target declared for "somethingNew"/
    );

    durable.dispose();
  });

  test("resetting state leaves instance config alone", () => {
    const durable = open();

    durable.update({ controlValues: { keep: "me" } });
    durable.update({ version: 3, data: { board: "marked" } });
    durable.flush();

    durable.clearSnapshot();

    assert.equal(durable.loadSnapshot(), null, "goof state is gone");
    assert.deepEqual(
      instanceRow().controlValues,
      { keep: "me" },
      "instance config is not goof state and must survive a reset"
    );

    durable.dispose();
  });

  test("dispose flushes anything still pending", () => {
    const durable = open();

    durable.update({ version: 9, data: { late: true } });
    durable.dispose();

    const reopened = open();
    assert.equal(reopened.loadSnapshot()?.version, 9);
    reopened.dispose();
  });
});
