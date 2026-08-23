import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Browser } from "playwright";
import { startPlatform, type Platform } from "../src/platform";
import {
  distinctCount,
  launchBrowser,
  openOverlay,
  pageProblems,
  peakScale,
  sampleSpeakers,
  sentFrames,
  waitForSpeakers,
} from "../src/overlay";

/**
 * The overlay's audio-reactive path, in a real browser.
 *
 * This is the half of M4 that no in-process test can reach. Speech is delivered as bytes over
 * HTTP, played by a media element, read by an `AnalyserNode` and written to a transform — and
 * every failure that path has actually had was invisible from Node. The worst of them, a
 * detached media element that Chrome collected while `play()` was still pending, produced no
 * console error, no failed request, and an `AudioContext` in `running`: nothing at all
 * distinguished it from working, and it survived because the only TTS provider that had ever
 * run was the silent one, so "no motion" already had a standing explanation.
 *
 * It costs nothing to run. `TTS_PROVIDER=fixture` returns checked-in real speech for any text
 * with no credentials and no metered spend, which is the whole reason that provider exists.
 */

/** Recorded by hand at 1.000 -> 1.337, so anything past this is unambiguous motion. */
const MOVED = 1.05;
const RESTING = 1;

/**
 * Long enough for alpha's channel to free, short enough that its audio is still playing.
 *
 * The director holds a channel for an estimate computed from the text's length, and the duet
 * fixture's alpha line is 55 characters — just under four seconds at the SDK's 14 chars per
 * second. The checked-in speech fixture is sixteen seconds whatever the text. Supersession
 * needs a press inside that gap, and this sits in the middle of it.
 */
const ALPHA_CHANNEL_FREES_MS = 4500;

let platform: Platform;
let browser: Browser;

before(async () => {
  platform = await startPlatform();
  browser = await launchBrowser();
}, { timeout: 180_000 });

after(async () => {
  await browser?.close();
  await platform?.stop();
});

describe("one speaker", () => {
  test("a spoken chat message visibly animates the selected viewer's avatar", { timeout: 120_000 }, async () => {
    await platform.start("inst-spotlight");
    const page = await openOverlay(browser, platform.overlayUrl("inst-spotlight"));

    // The avatar exists only once someone is selected, so this is also the state push
    // arriving over the socket — by the time it resolves, the overlay is live.
    await platform.inject("inst-spotlight", "pixel_pat", "!play");
    assert.equal((await platform.press("inst-spotlight", "reroll")).handled, true);
    await waitForSpeakers(page, ["spotlight"]);

    await platform.inject("inst-spotlight", "pixel_pat", "Hello from the spotlight.");

    const samples = await sampleSpeakers(page, ["spotlight"], 2000);
    const spotlight = samples.spotlight;

    assert.ok(
      peakScale(spotlight) > MOVED,
      `the avatar never left rest — peak scale ${peakScale(spotlight)}, ` +
        `${spotlight.length} frames sampled`
    );
    assert.ok(
      distinctCount(spotlight) > 10,
      `the avatar moved but not continuously — only ${distinctCount(spotlight)} distinct ` +
        `transforms across ${spotlight.length} frames, which is a stuck value rather than an envelope`
    );
    assert.deepEqual(pageProblems(page), []);
    await page.close();
  });
});

describe("two speakers", () => {
  test("each avatar moves to its own voice, and both move at once", { timeout: 120_000 }, async () => {
    await platform.start("inst-duet");
    const page = await openOverlay(browser, platform.overlayUrl("inst-duet"));
    await waitForSpeakers(page, ["alpha", "bravo"]);

    /**
     * Voicing one speaker alone is the assertion that carries this test. "Both avatars moved"
     * is satisfied by a single global amplitude fanned out to every subscriber — the exact
     * design the per-speaker analysers exist to replace — and only a speaker that stays still
     * while another talks can tell the two apart.
     */
    assert.equal((await platform.press("inst-duet", "speakAlpha")).handled, true);
    const solo = await sampleSpeakers(page, ["alpha", "bravo"], 2000);

    assert.ok(
      peakScale(solo.alpha) > MOVED,
      `alpha never moved while speaking — peak scale ${peakScale(solo.alpha)}`
    );
    assert.equal(
      peakScale(solo.bravo),
      RESTING,
      `bravo moved while alpha was the only speaker — peak scale ${peakScale(solo.bravo)}, ` +
        `so the two avatars are reading one shared amplitude rather than their own channels`
    );

    // M4's condition proper: both voiced at once, sampled on the same frames.
    assert.equal((await platform.press("inst-duet", "speakBoth")).handled, true);
    const both = await sampleSpeakers(page, ["alpha", "bravo"], 2000);

    assert.ok(
      peakScale(both.alpha) > MOVED && peakScale(both.bravo) > MOVED,
      `both speakers were voiced but only one animated — alpha ${peakScale(both.alpha)}, ` +
        `bravo ${peakScale(both.bravo)}`
    );
    assert.notEqual(
      both.alpha.join("|"),
      both.bravo.join("|"),
      "alpha and bravo produced identical frame-for-frame transforms, which means one analyser"
    );
    assert.deepEqual(pageProblems(page), []);
    await page.close();
  });
});

describe("speech completion", () => {
  /**
   * The half of `tts.speak(text, { await: true })` that lives in the browser.
   *
   * Only the page knows when a line stopped, so the runtime's sequencing is worth exactly as
   * much as this frame being sent — and in-process tests can drive the director's side of it
   * but cannot prove the media element's `ended` ever reaches a socket. That seam is the one
   * this harness exists for.
   *
   * Supersession is what makes this cheap. The checked-in speech fixture is sixteen seconds
   * long whatever the text, so waiting for a line to play out would cost the whole harness
   * more than every other assertion in it combined. A second line for the same speaker stops
   * the first one where it stands, which is an ending the overlay reports identically.
   */
  test("the overlay reports a line's end back up the socket", { timeout: 120_000 }, async () => {
    await platform.start("inst-duet");
    const page = await openOverlay(browser, platform.overlayUrl("inst-duet"));
    await waitForSpeakers(page, ["alpha", "bravo"]);

    assert.equal((await platform.press("inst-duet", "speakAlpha")).handled, true);
    await sampleSpeakers(page, ["alpha"], 500);
    assert.deepEqual(sentFrames(page), [], "nothing has ended yet, so nothing was reported");

    // The channel frees on the length estimate, well before the fixture's audio runs out —
    // so this second press is delivered while the first line is still playing, and displaces
    // it in the page.
    await new Promise((resolve) => setTimeout(resolve, ALPHA_CHANNEL_FREES_MS));
    assert.equal((await platform.press("inst-duet", "speakAlpha")).handled, true);

    // `sentFrames` reads an array this harness accumulates in Node as the socket writes go
    // by, so there is nothing in the page to wait on — only the frame itself to poll for.
    const deadline = Date.now() + 10_000;
    while (sentFrames(page).length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const reported = sentFrames(page).map((frame) => JSON.parse(frame) as Record<string, unknown>);
    assert.ok(
      reported.some((frame) => frame.type === "speechEnded" && typeof frame.speechId === "string"),
      `the displaced line was never reported as ended — frames sent: ${JSON.stringify(reported)}`
    );
    assert.deepEqual(pageProblems(page), []);
    await page.close();
  });
});
