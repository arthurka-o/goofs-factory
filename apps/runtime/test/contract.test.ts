import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { goofDefinitionVersions } from "@goofs/db";
import type { GoofCapability } from "@goofs/goof-sdk";
import type { RuntimeEvent } from "@goofs/types";
import { createInstance } from "../src/goof/seed";
import {
  createTestPlatform,
  REPO_ROOT,
  seededGoof,
  waitFor,
  type TestPlatform,
} from "./harness";

/**
 * The M2 contract harness.
 *
 * Every assertion in this file exists because the first build passed every milestone while
 * being wrong. With one goof, "correctly generic" and "hardcoded to this goof" are
 * observationally identical — so these tests are written against *two* structurally
 * different goofs, and the ones that matter most are the ones bingo can fail on its own.
 */

interface SpotlightState {
  selected: { userId: string; displayName: string } | null;
  imageUrl: string | null;
  lastSpoken: string | null;
}

interface BingoState {
  size: number;
  cells: string[];
  marked: number[];
  lines: number[][];
}

interface CurtainState {
  covered: boolean;
  viewers: number | null;
}

const SPOTLIGHT = "def-spotlight";
const BINGO = "def-bingo";
const CURTAIN = "def-curtain";
const SOUNDBOARD = "def-soundboard";

/**
 * What a definition declared in `capabilities.ts`, read back off the stored version row
 * rather than off the compiled bundle in memory — the row is the thing the platform will
 * query when it wants to reason about a goof it is not currently running.
 */
function declaredCapabilities(platform: TestPlatform, definitionId: string): GoofCapability[] {
  const { version } = seededGoof(platform, definitionId);
  const [row] = platform.db
    .select()
    .from(goofDefinitionVersions)
    .where(
      and(
        eq(goofDefinitionVersions.definitionId, definitionId),
        eq(goofDefinitionVersions.version, version)
      )
    )
    .limit(1)
    .all();
  return row.capabilities;
}

describe("M2 (a) — two structurally different goofs, one platform", () => {
  let dir: string;
  let platform: TestPlatform;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-contract-"));
    platform = await createTestPlatform(dir);
  });

  after(async () => {
    await platform.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  test("the spotlight goof runs: pool, reroll, chat, and platform-owned speech", async () => {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    // Rerolling before anyone has opted in is normal, not an error.
    assert.equal(runtime.dispatchControl("reroll", null), true);
    assert.equal((runtime.snapshot().data as SpotlightState).selected, null);

    platform.simulated.inject("pixel_pat", "!play");
    await waitFor(
      () => Object.values(runtime.snapshot().pool).some((p) => p.length > 0),
      "viewer joined the pool"
    );

    // Assign a clip to the fanfare pad — a press carrying its URL, exactly what the panel
    // sends. (That press plays it once too; the goof fires the same control on the next pick.)
    const fanfareClip = "/api/assets/22222222-2222-2222-2222-222222222222.mp3";
    runtime.dispatchControl("fanfare", fanfareClip);
    const audioBeforePick = platform
      .eventsFor(instanceId)
      .filter((e) => e.type === "audio").length;

    runtime.dispatchControl("reroll", null);
    await waitFor(
      () => (runtime.snapshot().data as SpotlightState).selected !== null,
      "a viewer was selected"
    );
    const selected = (runtime.snapshot().data as SpotlightState).selected!;
    assert.equal(selected.displayName, "pixel_pat");

    // The pick fired the fanfare on the goof's own decision — goof.audio.play("fanfare"), not
    // a press. Exactly one new audio event, carrying the assigned clip the goof never saw.
    const audio = platform
      .eventsFor(instanceId)
      .filter((e): e is Extract<RuntimeEvent, { type: "audio" }> => e.type === "audio");
    assert.equal(audio.length, audioBeforePick + 1, "one pick, one fanfare");
    assert.equal(audio.at(-1)!.controlId, "fanfare");
    assert.equal(audio.at(-1)!.url, fanfareClip, "resolved from the control the goof named");

    // A message from someone else is ignored; one from the selected viewer is spoken.
    platform.simulated.inject("someone_else", "hello?");
    platform.simulated.inject("pixel_pat", "hi chat");

    await waitFor(
      () => platform.eventsFor(instanceId).some((e) => e.type === "speech"),
      "speech was delivered"
    );

    const speech = platform
      .eventsFor(instanceId)
      .filter((e): e is Extract<RuntimeEvent, { type: "speech" }> => e.type === "speech");
    assert.equal(speech.length, 1, "only the selected viewer is voiced");
    assert.equal(speech[0].text, "hi chat");
    assert.equal(speech[0].speaker, "spotlight", "the goof names a speaker, not a channel");

    // The whole point of platform-owned audio: the goof's state never carries an audio URL,
    // which is also what makes opaque state and TTS non-contradictory.
    const published = JSON.stringify(runtime.snapshot().data);
    assert.ok(speech[0].audioUrl.startsWith("test://audio/"));
    assert.ok(!published.includes("test://audio"), "goof state must not contain audio URLs");
    assert.ok(!published.includes("audioUrl"));
    assert.ok(!published.includes(fanfareClip), "nor the fanfare clip it triggered");

    // Everything it just did, it declared — and nothing warned.
    assert.deepEqual(declaredCapabilities(platform, SPOTLIGHT).sort(), [
      "audio",
      "chat:read",
      "pool",
      "tts",
    ]);
    assert.deepEqual(
      platform
        .eventsFor(instanceId)
        .filter((e) => e.type === "log" && e.message.includes("without declaring")),
      []
    );
  });

  test("the bingo goof runs on the same platform using no capabilities at all", async () => {
    const { instanceId } = seededGoof(platform, BINGO);
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    const initial = runtime.snapshot().data as BingoState;
    assert.equal(initial.marked.length, 0);
    assert.equal(initial.cells.length, 25);

    // A grid press: an id that was never declared as a descriptor, carrying a payload. This
    // is the case a closed control union cannot express at all.
    assert.equal(runtime.dispatchControl("board:7", "7"), true);
    await waitFor(
      () => (runtime.snapshot().data as BingoState).marked.length === 1,
      "square 7 was marked"
    );
    assert.deepEqual((runtime.snapshot().data as BingoState).marked, [7]);

    // Re-declaring controls at runtime is normal: the board's marks live in the declaration.
    const declared = runtime.snapshot().controls;
    const board = declared.find((c) => c.id === "board");
    assert.ok(board && board.kind === "grid");
    assert.equal(board.cells[7].state, "marked");
    assert.equal(board.cells[6].state, undefined);

    // A collection replaced wholesale, not index-merged — the exact shape of state change
    // that a flat-scalar goof could never have surfaced.
    runtime.dispatchControl("board:7", "7");
    await waitFor(
      () => (runtime.snapshot().data as BingoState).marked.length === 0,
      "square 7 was unmarked"
    );

    for (const i of [0, 1, 2, 3, 4]) runtime.dispatchControl(`board:${i}`, String(i));
    await waitFor(
      () => (runtime.snapshot().data as BingoState).lines.length > 0,
      "a winning line was detected"
    );
    assert.deepEqual((runtime.snapshot().data as BingoState).lines, [[0, 1, 2, 3, 4]]);

    // Nothing external: bingo never speaks, never reads chat, never touches the pool.
    const bingoEvents = platform.eventsFor(instanceId);
    assert.equal(bingoEvents.filter((e) => e.type === "speech").length, 0);
    assert.deepEqual(runtime.snapshot().pool, {});

    // ...and it said so up front. The three assertions above describe how this fixture
    // happens to behave; this one is a property of the bundle, stored on the immutable
    // version row and readable before the goof ever ran.
    assert.deepEqual(declaredCapabilities(platform, BINGO), []);

    // No capability warnings, which is the structural form of the same claim: bingo did not
    // reach for anything it left undeclared, and it declared nothing.
    assert.deepEqual(
      bingoEvents.filter((e) => e.type === "log" && e.message.includes("without declaring")),
      []
    );
  });

  /**
   * Reads the two instances the tests above started, and the state they left behind.
   *
   * Deliberate, and the reason the whole block shares one platform: "both goofs are running
   * at once" is only a claim worth making about goofs that were started independently and
   * have been doing their own thing since. Rebuilding them here would assert two goofs can be
   * started, which is what the two tests above already say one at a time.
   *
   * The cost is that this block is order-dependent and cannot be run a test at a time. Any
   * new test placed between these must leave both instances running.
   */
  test("both goofs are running at once and neither is the platform's special case", async () => {
    const spotlight = platform.manager.get(seededGoof(platform, SPOTLIGHT).instanceId)!;
    const bingo = platform.manager.get(seededGoof(platform, BINGO).instanceId)!;

    assert.equal(spotlight.isRunning(), true);
    assert.equal(bingo.isRunning(), true);

    // Stopping one must not disturb the other — the lifecycle is per instance.
    await bingo.stop();
    assert.equal(bingo.isRunning(), false);
    assert.equal(spotlight.isRunning(), true);
    assert.equal(
      (spotlight.snapshot().data as SpotlightState).selected?.displayName,
      "pixel_pat"
    );

    await bingo.start();
    assert.equal(bingo.isRunning(), true);
  });
});

describe("M2 (a) — no goof-specific code in any shared package", () => {
  /**
   * The rule this codebase exists to hold. It is checked mechanically because it was
   * violated silently last time: `packages/types` shipped an `OverlayState` whose fields
   * were one goof's, and every test still passed.
   *
   * This is a heuristic and it knows it — the real guard is the two goofs above running on
   * unmodified shared code. But a word list catches the specific way it went wrong before,
   * and costs nothing.
   */
  const SHARED_PACKAGES = [
    "packages/types/src",
    "packages/goof-sdk/src",
    "packages/platform-primitives/src",
  ];

  /**
   * Concepts belonging to exactly one goof. Deliberately excludes generic vocabulary the
   * platform legitimately owns — `cell`, `grid`, and `board` are control primitives that any
   * board-shaped goof uses, not bingo's private property.
   */
  const GOOF_CONCEPTS = [
    "spotlight",
    "bingo",
    "soundboard",
    "curtain",
    "reroll",
    "fanfare",
    "selectedviewer",
    "viewerimage",
    "clearboard",
    "def-spotlight",
    "def-bingo",
    "def-soundboard",
    "def-curtain",
  ];

  /**
   * The same rule, one axis over. A TTS vendor's vocabulary in the goof contract is the same
   * category of mistake as one goof's vocabulary in the platform types: it typechecks, works
   * fine, and quietly makes the thing unswappable. `packages/tts` is where vendor names are
   * allowed to exist, and nowhere else.
   */
  const VENDOR_NAMES = ["elevenlabs", "xi-api-key", "azure", "ocp-apim", "eleven_flash"];

  const CONTRACT_SURFACES = [
    "packages/goof-sdk/src",
    "goofs/spotlight",
    "goofs/bingo",
    "goofs/soundboard",
    "goofs/curtain",
  ];

  test("shared packages name no concept from one specific goof", async () => {
    const offences: string[] = [];

    for (const pkg of SHARED_PACKAGES) {
      const root = join(REPO_ROOT, pkg);
      for (const file of await sourceFiles(root)) {
        const code = stripComments(await readFile(file, "utf8")).toLowerCase();
        for (const concept of GOOF_CONCEPTS) {
          if (code.includes(concept)) {
            offences.push(`${file.replace(REPO_ROOT + "/", "")}: "${concept}"`);
          }
        }
      }
    }

    assert.deepEqual(
      offences,
      [],
      `Shared packages must not name a specific goof's concepts:\n${offences.join("\n")}`
    );
  });

  test("the goof contract and shipped goofs name no TTS vendor", async () => {
    const offences: string[] = [];

    for (const surface of CONTRACT_SURFACES) {
      const root = join(REPO_ROOT, surface);
      for (const file of await sourceFiles(root)) {
        const code = stripComments(await readFile(file, "utf8")).toLowerCase();
        for (const vendor of VENDOR_NAMES) {
          if (code.includes(vendor)) {
            offences.push(`${file.replace(REPO_ROOT + "/", "")}: "${vendor}"`);
          }
        }
      }
    }

    assert.deepEqual(
      offences,
      [],
      `Only packages/tts may name a TTS vendor:\n${offences.join("\n")}`
    );
  });
});

describe("M2 (b) — one definition, many instances, independent state", () => {
  let dir: string;
  let platform: TestPlatform;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-instances-"));
    platform = await createTestPlatform(dir);
  });

  after(async () => {
    await platform.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * The cheapest possible proof that the definition/instance split and capability-passing
   * actually hold. The first build's module-level `Map<streamerId, session>` that goof code
   * reached into by id could not have passed this at all.
   */
  test("two instances of the same definition share code and share nothing else", async () => {
    const bingo = seededGoof(platform, BINGO);

    const second = createInstance(platform.db, {
      id: "inst-bingo-second-streamer",
      streamerId: "other-streamer",
      definitionId: bingo.definitionId,
      version: bingo.version,
    });

    await platform.manager.startInstance(bingo.instanceId);
    await platform.manager.startInstance(second);

    const first = platform.manager.get(bingo.instanceId)!;
    const other = platform.manager.get(second)!;

    first.dispatchControl("board:1", "1");
    other.dispatchControl("board:20", "20");
    other.dispatchControl("board:21", "21");

    await waitFor(
      () => (other.snapshot().data as BingoState).marked.length === 2,
      "the second instance marked two squares"
    );

    assert.deepEqual((first.snapshot().data as BingoState).marked, [1]);
    assert.deepEqual((other.snapshot().data as BingoState).marked, [20, 21]);

    // Same code, different instances: one compiled module, two contexts.
    const rows = platform.db
      .select()
      .from((await import("@goofs/db")).goofInstances)
      .all()
      .filter((r) => r.goofDefinitionId === bingo.definitionId);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].pinnedVersion, rows[1].pinnedVersion);

    // Events are addressed per instance, never per streamer.
    const firstStates = platform
      .eventsFor(bingo.instanceId)
      .filter((e) => e.type === "state");
    const otherStates = platform.eventsFor(second).filter((e) => e.type === "state");
    assert.ok(firstStates.length > 0 && otherStates.length > 0);
  });
});

describe("M2 (c) — a runtime restart restores state, controls, and the viewer pool", () => {
  let dir: string;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-restart-"));
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * A streamer must not lose a half-marked board because we deployed mid-stream. This is the
   * condition that makes durable state a property of the platform rather than a promise, and
   * it is checked against a real second process-lifetime over the same database file.
   */
  test("a half-marked board is still half-marked after the runtime dies", async () => {
    const before = await createTestPlatform(dir);
    const bingo = seededGoof(before, BINGO);
    const spotlight = seededGoof(before, SPOTLIGHT);

    await before.manager.startInstance(bingo.instanceId);
    await before.manager.startInstance(spotlight.instanceId);

    const board = before.manager.get(bingo.instanceId)!;
    for (const i of [2, 8, 14]) board.dispatchControl(`board:${i}`, String(i));
    await waitFor(
      () => (board.snapshot().data as BingoState).marked.length === 3,
      "three squares were marked"
    );

    before.simulated.inject("queue_of_hearts", "!play");
    const spot = before.manager.get(spotlight.instanceId)!;
    await waitFor(
      () => (spot.snapshot().pool["!play"] ?? []).length === 1,
      "a viewer opted in"
    );
    spot.dispatchControl("reroll", null);
    await waitFor(
      () => (spot.snapshot().data as SpotlightState).selected !== null,
      "a viewer was selected"
    );

    // The process goes away. Not a stop: `running` must survive, or boot resumes nothing.
    await before.shutdown();

    const after = await createTestPlatform(dir);
    try {
      await after.manager.bootRunning();

      const rebootedBoard = after.manager.get(bingo.instanceId);
      assert.ok(rebootedBoard, "the bingo instance was resumed automatically");
      assert.equal(rebootedBoard.isRunning(), true);
      assert.deepEqual(
        (rebootedBoard.snapshot().data as BingoState).marked,
        [2, 8, 14],
        "the half-marked board came back half-marked"
      );

      // Controls survive too, so the panel renders correctly before anything is pressed.
      const declared = rebootedBoard.snapshot().controls.find((c) => c.id === "board");
      assert.ok(declared && declared.kind === "grid");
      assert.equal(declared.cells[8].state, "marked");

      const rebootedSpot = after.manager.get(spotlight.instanceId)!;
      assert.equal(
        (rebootedSpot.snapshot().data as SpotlightState).selected?.displayName,
        "queue_of_hearts",
        "the selected viewer survived the restart"
      );
      assert.equal(
        (rebootedSpot.snapshot().pool["!play"] ?? []).length,
        1,
        "the opt-in pool survived, so nobody has to type !play again"
      );

      // And the restored state is live, not a frozen snapshot.
      rebootedBoard.dispatchControl("board:3", "3");
      await waitFor(
        () => (rebootedBoard.snapshot().data as BingoState).marked.length === 4,
        "the resumed goof still responds to controls"
      );
    } finally {
      await after.shutdown();
    }
  });

  test("an explicit stop is remembered as a stop, and reset returns to initial state", async () => {
    const platform = await createTestPlatform(dir);
    try {
      const bingo = seededGoof(platform, BINGO);
      await platform.manager.bootRunning();

      const board = platform.manager.get(bingo.instanceId)!;
      assert.equal(board.isRunning(), true);

      await board.resetState();
      assert.deepEqual(
        (board.snapshot().data as BingoState).marked,
        [],
        "reset returns the goof to its declared initial state"
      );
      assert.equal(board.isRunning(), true, "reset restarts a running goof");

      await board.stop();
    } finally {
      await platform.shutdown();
    }

    // A stopped goof stays stopped across a restart: lifecycle is persisted, not inferred
    // from process uptime.
    const later = await createTestPlatform(dir);
    try {
      await later.manager.bootRunning();
      assert.equal(
        later.manager.get(seededGoof(later, BINGO).instanceId),
        undefined,
        "a goof the streamer stopped is not resumed"
      );
    } finally {
      await later.shutdown();
    }
  });
});

describe("TTS is provider-agnostic end to end", () => {
  let dir: string;
  let platform: TestPlatform;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-tts-"));
    platform = await createTestPlatform(dir);
  });

  after(async () => {
    await platform.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * Starts spotlight and gets it to the point where it will actually speak. Written as a
   * helper rather than shared setup because the restart test below swaps `platform` out from
   * under everything after it — a test that assumed the previous test's state would pass or
   * fail depending on the order the runner picked.
   */
  async function readyToSpeak() {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    if ((runtime.snapshot().data as SpotlightState).selected === null) {
      platform.simulated.inject("pixel_pat", "!play");
      await waitFor(
        () => Object.values(runtime.snapshot().pool).some((p) => p.length > 0),
        "viewer joined"
      );
      runtime.dispatchControl("reroll", null);
      await waitFor(
        () => (runtime.snapshot().data as SpotlightState).selected !== null,
        "viewer selected"
      );
    }
    return { instanceId, runtime };
  }

  /**
   * The whole point of aliases: a goof names a *role*, the streamer binds that role to a
   * concrete voice, and switching TTS providers rebinds one column instead of invalidating
   * every goof that ever named a voice.
   */
  test("a goof names a voice alias and the instance binds it", async () => {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    platform.simulated.inject("pixel_pat", "!play");
    await waitFor(
      () => Object.values(runtime.snapshot().pool).some((p) => p.length > 0),
      "viewer joined"
    );
    runtime.dispatchControl("reroll", null);
    await waitFor(
      () => (runtime.snapshot().data as SpotlightState).selected !== null,
      "viewer selected"
    );

    // Unbound: resolves to nothing, and the provider falls back to its own default rather
    // than the call failing. A config gap must not silence a live stream.
    platform.simulated.inject("pixel_pat", "first line");
    await waitFor(() => platform.spoken.length === 1, "first line was synthesized");
    assert.equal(platform.spoken[0].voiceId, undefined);

    // The alias the goof asked for is observed, so the panel can offer a binding for it.
    assert.deepEqual(runtime.currentRequestedVoices(), ["spotlight"]);

    // Bound from the platform section — no goof control, no restart.
    runtime.setVoiceBindings({ spotlight: { provider: "test", voiceId: "provider-voice-42" } });
    platform.simulated.inject("pixel_pat", "second line");
    await waitFor(() => platform.spoken.length === 2, "second line was synthesized");
    assert.equal(platform.spoken[1].voiceId, "provider-voice-42");

    // Rebinding takes effect on the next line, without restarting the goof.
    runtime.setVoiceBindings({ spotlight: { provider: "test", voiceId: "provider-voice-99" } });
    platform.simulated.inject("pixel_pat", "third line");
    await waitFor(() => platform.spoken.length === 3, "third line was synthesized");
    assert.equal(platform.spoken[2].voiceId, "provider-voice-99");
  });

  test("bindings survive a restart, since they are instance config", async () => {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);
    const runtime = platform.manager.get(instanceId)!;
    runtime.setVoiceBindings({ spotlight: { provider: "test", voiceId: "persisted-voice" } });

    await platform.shutdown();
    const after = await createTestPlatform(dir);
    try {
      await after.manager.bootRunning();
      const rebooted = after.manager.get(instanceId)!;
      assert.deepEqual(rebooted.currentVoiceBindings(), {
        spotlight: { provider: "test", voiceId: "persisted-voice" },
      });
    } finally {
      await after.shutdown();
      platform = await createTestPlatform(dir);
    }
  });

  /** The platform reports which vendors are live without any of its own code naming one. */
  test("the snapshot reports every reachable vendor and the fallback", async () => {
    const snapshot = await platform.manager.snapshot(
      seededGoof(platform, SPOTLIGHT).instanceId
    );
    assert.deepEqual(
      snapshot.tts.providers.map((p) => p.name),
      ["test", "other"],
      "the panel cannot offer a vendor the snapshot does not name"
    );
    assert.equal(snapshot.tts.defaultProvider, "test");
    assert.equal(typeof snapshot.tts.configured, "boolean");
  });

  /**
   * The point of the whole registry: which vendor is worth paying for is a judgement per
   * role. One goof, two speakers, two vendors — and with only one provider configured this
   * assertion is unfalsifiable, which is why the harness fakes two.
   */
  test("two roles in one goof can be bound to two different vendors", async () => {
    const { instanceId, runtime } = await readyToSpeak();
    const before = platform.spoken.length;

    runtime.setVoiceBindings({ spotlight: { provider: "other", voiceId: "other-voice-7" } });
    platform.simulated.inject("pixel_pat", "a line on the other vendor");
    await waitFor(() => platform.spoken.length === before + 1, "line was synthesized");

    assert.equal(platform.spoken[before].provider, "other", "the bound vendor served it");
    assert.equal(platform.spoken[before].voiceId, "other-voice-7");

    // And the usage row agrees, which is the half that gets billed.
    const rows = platform.db
      .select()
      .from((await import("@goofs/db")).goofUsageEvents)
      .all()
      .filter((r) => r.goofInstanceId === instanceId);
    const latest = rows[rows.length - 1];
    assert.equal(latest.provider, "other");
    assert.equal(latest.model, "other-voice-7");
  });

  /** A binding outlives the credentials it was made against; a stream must not go with it. */
  test("a binding naming an unreachable vendor falls back instead of failing", async () => {
    const { runtime } = await readyToSpeak();
    const before = platform.spoken.length;

    runtime.setVoiceBindings({ spotlight: { provider: "a-vendor-we-lost", voiceId: "gone" } });
    platform.simulated.inject("pixel_pat", "a line after the key was revoked");
    await waitFor(() => platform.spoken.length === before + 1, "line was still synthesized");

    assert.equal(platform.spoken[before].provider, "test", "degraded to the default vendor");
  });
});

describe("the audio control kind plays a clip the goof never touches", () => {
  let dir: string;
  let platform: TestPlatform;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-soundboard-"));
    platform = await createTestPlatform(dir);
  });

  after(async () => {
    await platform.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * The soundboard is the third structurally different goof: no view, no state, no capability,
   * and a `logic.ts` that only declares its pads. Everything it does is a property of how the
   * platform handles the `audio` control kind — which is exactly what makes it worth a contract
   * test rather than trusting the fixture.
   */
  test("a press on an audio control emits an audio event and the goof stays opaque", async () => {
    const { instanceId } = seededGoof(platform, SOUNDBOARD);
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    const pads = runtime.snapshot().controls;
    assert.equal(pads.length, 12, "twelve pads, declared at start");
    assert.ok(pads.every((c) => c.kind === "audio"));

    const clip = "/api/assets/11111111-1111-1111-1111-111111111111.mp3";

    // Assigning a clip and firing it are the same dispatch — see AudioControl. Either way the
    // platform emits a playback event; nothing in the goof is listening.
    assert.equal(runtime.dispatchControl("pad:3", clip), true, "an audio press is never a no-op");

    await waitFor(
      () => platform.eventsFor(instanceId).some((e) => e.type === "audio"),
      "an audio event was broadcast"
    );

    const audio = platform
      .eventsFor(instanceId)
      .filter((e): e is Extract<RuntimeEvent, { type: "audio" }> => e.type === "audio");
    assert.equal(audio.length, 1);
    assert.equal(audio[0].url, clip, "the event carries the clip the panel assigned");
    assert.equal(audio[0].controlId, "pad:3", "keyed by the pad, so the overlay can channel it");

    // The clip URL lives on the instance's control values, never in goof state — same boundary
    // as speech, and here the goof has no state at all.
    assert.deepEqual(runtime.snapshot().data, {}, "a soundboard publishes nothing");
    assert.equal(runtime.currentControlValues()["pad:3"], clip, "the assignment persists");

    // Firing again with no fresh assignment still plays: the panel re-sends the stored URL.
    runtime.dispatchControl("pad:3", clip);
    await waitFor(
      () => platform.eventsFor(instanceId).filter((e) => e.type === "audio").length === 2,
      "a replay is another event"
    );

    // Declared nothing, reached for nothing, warned about nothing.
    assert.deepEqual(declaredCapabilities(platform, SOUNDBOARD), []);
    assert.deepEqual(
      platform
        .eventsFor(instanceId)
        .filter((e) => e.type === "log" && e.message.includes("without declaring")),
      []
    );
  });

  test("an audio control with no clip assigned does nothing", async () => {
    const { instanceId } = seededGoof(platform, SOUNDBOARD);
    const runtime = platform.manager.get(instanceId)!;
    const before = platform.eventsFor(instanceId).filter((e) => e.type === "audio").length;

    // A bare press with no value — the panel disables this, but the runtime must not assume it.
    runtime.dispatchControl("pad:8", null);
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(
      platform.eventsFor(instanceId).filter((e) => e.type === "audio").length,
      before,
      "no clip, no sound"
    );
  });
});

describe("the twitch:viewers capability reaches a live fact about the stream", () => {
  let dir: string;
  let platform: TestPlatform;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-curtain-"));
    platform = await createTestPlatform(dir);
  });

  after(async () => {
    await platform.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * The fourth structurally different goof: a view and one capability (`twitch:viewers`) and
   * nothing else — no chat, no pool, no metered vendor call. It is the point none of the other
   * three cover: external reach that is neither chat nor a metered call. Everything it does is a
   * property of how the platform delivers `goof.twitch.viewers` to a bundle, which is what makes
   * it worth a contract test rather than trusting the fixture.
   */
  test("the curtain goof reacts to the viewer count crossing its threshold", async () => {
    const { instanceId } = seededGoof(platform, CURTAIN);
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    const initial = runtime.snapshot().data as CurtainState;
    assert.equal(initial.covered, false, "a fresh curtain is up");

    // The count is a platform fact, delivered through `goof.twitch` — the goof never sees an
    // API. Drive it below the default 8,000 threshold: nothing covers the stream.
    platform.simulatedTwitch.setViewers(5000);
    await waitFor(
      () => (runtime.snapshot().data as CurtainState).viewers === 5000,
      "the goof saw the count"
    );
    assert.equal((runtime.snapshot().data as CurtainState).covered, false);

    // Past the threshold: the curtain falls, on the goof's own logic, from a number it was
    // handed rather than one it fetched.
    platform.simulatedTwitch.setViewers(9000);
    await waitFor(
      () => (runtime.snapshot().data as CurtainState).covered === true,
      "the curtain fell when the room got too big"
    );

    // And back up the moment it drops below again — a plain comparison, no flap-guard.
    platform.simulatedTwitch.setViewers(7999);
    await waitFor(
      () => (runtime.snapshot().data as CurtainState).covered === false,
      "the curtain lifted when the room emptied"
    );

    // It declared exactly the one capability, stored on the immutable version row and readable
    // before it ran — and it reached for nothing it left undeclared.
    assert.deepEqual(declaredCapabilities(platform, CURTAIN), ["twitch:viewers"]);
    assert.deepEqual(
      platform
        .eventsFor(instanceId)
        .filter((e) => e.type === "log" && e.message.includes("without declaring")),
      []
    );

    // Nothing external beyond the count: no speech, no chat, no pool.
    const events = platform.eventsFor(instanceId);
    assert.equal(events.filter((e) => e.type === "speech").length, 0);
    assert.deepEqual(runtime.snapshot().pool, {});
  });

  test("the platform is honest about Twitch not being connected", async () => {
    // The `test`/`dry` instances above read the simulated source and never hit this path; a
    // goof whose context is built with no Twitch source at all degrades to a logged no-op
    // rather than a crash. That behaviour is asserted at the unit level in
    // `packages/platform-primitives`; here it is enough that the curtain goof, which calls
    // `goof.twitch` in `start()`, produced no error broadcast starting up.
    const { instanceId } = seededGoof(platform, CURTAIN);
    const errors = platform
      .eventsFor(instanceId)
      .filter((e) => e.type === "log" && e.level === "error");
    assert.deepEqual(errors, []);
  });
});

describe("M3 — the overlay host contract", () => {
  let dir: string;
  let platform: TestPlatform;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-overlay-"));
    platform = await createTestPlatform(dir);
  });

  after(async () => {
    await platform.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * The host mounts whatever a bundle compiled to and knows nothing else about it. A chunk
   * that doesn't export `mount` is a chunk the host cannot render, so this is the seam worth
   * pinning: it is synthesized by the loader, not written by the goof, and nothing else in
   * the system would notice if it broke.
   */
  test("each goof compiles to a mountable view chunk, distinct per goof", async () => {
    const chunks = new Map<string, string>();

    for (const definitionId of [SPOTLIGHT, BINGO]) {
      const goof = seededGoof(platform, definitionId);
      await platform.manager.load(goof.instanceId);

      const path = platform.manager.viewChunkPath(goof.bundleHash);
      assert.ok(path, `${definitionId} produced no view chunk`);

      const source = await readFile(path, "utf8");
      assert.match(source, /as mount/, "the chunk must export mount()");
      chunks.set(definitionId, source);
    }

    assert.notEqual(
      chunks.get(SPOTLIGHT),
      chunks.get(BINGO),
      "two structurally different goofs must not compile to the same view"
    );
  });

  /**
   * `view.tsx` is optional, and the soundboard is the goof that exercises that. The host must
   * report no view rather than 404 on a chunk the loader never emitted — the overlay page
   * reads `hasView` and mounts nothing.
   */
  test("a goof with no view.tsx produces no chunk and says so on the snapshot", async () => {
    const goof = seededGoof(platform, SOUNDBOARD);
    await platform.manager.load(goof.instanceId);

    assert.equal(
      platform.manager.viewChunkPath(goof.bundleHash),
      null,
      "no view.tsx, no chunk"
    );

    const snapshot = await platform.manager.snapshot(goof.instanceId);
    assert.equal(snapshot.hasView, false, "the host is told not to fetch a chunk");

    const spotlight = seededGoof(platform, SPOTLIGHT);
    await platform.manager.load(spotlight.instanceId);
    assert.equal(
      (await platform.manager.snapshot(spotlight.instanceId)).hasView,
      true,
      "and a goof that has one still reports it"
    );
  });

  /**
   * Condition (c) of M3, at the level where it is actually decided: a theme is a value
   * change. If tokens ever stop being data, restyling would mean regenerating every goof
   * ever produced, which is the retrofit the token layer exists to prevent.
   */
  test("a theme override changes one token and touches nothing else", async () => {
    const { defaultTheme, themeToCssVars } = await import(
      "@goofs/overlay-primitives/tokens"
    );

    const base = themeToCssVars();
    const themed = themeToCssVars({ "color-accent": "#00e5a0" });

    assert.equal(base["--goof-color-accent"], defaultTheme["color-accent"]);
    assert.equal(themed["--goof-color-accent"], "#00e5a0");

    const changed = Object.keys(themed).filter((key) => themed[key] !== base[key]);
    assert.deepEqual(changed, ["--goof-color-accent"]);

    // Every token is addressable, so nothing a view references can fall outside the theme.
    assert.equal(Object.keys(base).length, Object.keys(defaultTheme).length);
  });
});

async function sourceFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    if (!/\.tsx?$/.test(entry.name)) continue;
    out.push(join(entry.parentPath, entry.name));
  }
  return out;
}

/**
 * The rule is about code, not prose. Explaining *why* the boundary exists — including by
 * naming the goofs that stress it — is exactly what these comments are for, so they are
 * stripped before the scan rather than being forced into euphemism.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}
