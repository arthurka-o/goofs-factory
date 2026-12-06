import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { createTestPlatform, seededGoof, waitFor, type TestPlatform } from "./harness";
import { SPOTLIGHT, type SpotlightState } from "./contract-harness";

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

describe("TTS is provider-agnostic end to end", () => {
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
      "viewer joined the pool"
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
