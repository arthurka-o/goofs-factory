import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { chromium, type Browser } from "playwright";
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

/** Run with TTS_PROVIDER=fixture: checked-in speech for any text, no credentials, no metered spend. */
const MOVED = 1.05;
const RESTING = 1;

/**
 * Alpha's channel frees ~4s in (55 chars at 14 chars/s); the fixture audio runs 16s.
 * 4500ms sits between the two, so a second press displaces the first line while it still plays.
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

describe("preview mute", () => {
  /**
   * `?preview=1` starts muted; the mute toggle arrives over postMessage.
   * Muted is master gain zero with the context running, so a muted line advances in real time, not frozen.
   */
  test("a line played while muted advances in real time and is not replayed on unmute", { timeout: 120_000 }, async () => {
    await platform.start("inst-spotlight");
    const page = await openOverlay(
      browser,
      `${platform.overlayUrl("inst-spotlight")}?preview=1`
    );

    await platform.inject("inst-spotlight", "pixel_pat", "!play");
    assert.equal((await platform.press("inst-spotlight", "reroll")).handled, true);
    await waitForSpeakers(page, ["spotlight"]);

    assert.equal(
      await page.evaluate(() => (window as { __previewAudioState?: string }).__previewAudioState),
      "muted",
      "the preview did not come up muted"
    );

    await platform.inject("inst-spotlight", "pixel_pat", "A fairly long spoken line for the spotlight to read aloud.");
    await page.waitForFunction(() => document.querySelectorAll("audio").length > 0, undefined, {
      timeout: 30_000,
    });

    // The avatar animates even while muted — the analyser sits before the master gain — which
    // is how we know the line is genuinely playing (silently), not dropped.
    assert.ok(
      peakScale((await sampleSpeakers(page, ["spotlight"], 1500)).spotlight) > MOVED,
      "the muted line was not playing at all"
    );

    await new Promise((resolve) => setTimeout(resolve, 2500));
    const muted = await page.evaluate(() => {
      const a = document.querySelector("audio")!;
      return { t: a.currentTime, count: document.querySelectorAll("audio").length };
    });
    assert.ok(
      muted.t > 2,
      `the muted line did not advance in real time — currentTime ${muted.t}, which is a frozen (suspended) context`
    );

    await page.evaluate(() =>
      window.postMessage({ type: "goofs:preview-audio", muted: false }, "*")
    );
    await new Promise((resolve) => setTimeout(resolve, 600));
    const unmuted = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll("audio"));
      return {
        t: els[0]?.currentTime ?? 0,
        count: els.length,
        state: (window as { __previewAudioState?: string }).__previewAudioState,
      };
    });

    assert.equal(unmuted.state, "unmuted");
    assert.equal(
      unmuted.count,
      muted.count,
      "unmuting created another audio element — the line was replayed from the start"
    );
    assert.ok(
      unmuted.t >= muted.t,
      `currentTime went backwards on unmute (${muted.t} -> ${unmuted.t}) — the line restarted instead of continuing live`
    );
    assert.deepEqual(pageProblems(page), []);
    await page.close();
  });

  /** Mount-time `resume()` calls must stay unawaited: a pending one can fire its gain-to-zero after the unmute's gain-to-one. */
  test("unmuting takes one click even when the browser parked the context on load", { timeout: 120_000 }, async () => {
    const strict = await chromium.launch({
      args: ["--autoplay-policy=document-user-activation-required"],
    });
    try {
      await platform.start("inst-spotlight");
      const page = await strict.newPage({ viewport: { width: 1280, height: 720 } });
      const overlay = `${platform.overlayUrl("inst-spotlight")}?preview=1`;
      // A stand-in panel: a real button, and the overlay in an inert iframe, exactly as the
      // control panel embeds it.
      await page.setContent(
        `<button id="toggle" style="font-size:20px">toggle</button>` +
          `<iframe id="f" src="${overlay}" width="960" height="540" style="pointer-events:none"></iframe>` +
          `<script>
             let muted = true;
             document.getElementById("toggle").onclick = () => {
               muted = !muted;
               document.getElementById("f").contentWindow.postMessage(
                 { type: "goofs:preview-audio", muted }, "*"
               );
             };
           </script>`,
        { waitUntil: "domcontentloaded" }
      );

      const body = page.frameLocator("#f").locator("body");
      const frameState = () =>
        body.evaluate(() => (window as { __previewAudioState?: string }).__previewAudioState);

      await body.waitFor({ state: "attached", timeout: 30_000 });
      for (let i = 0; i < 40 && (await frameState()) === undefined; i++) {
        await page.waitForTimeout(250);
      }
      assert.equal(await frameState(), "muted", "did not come up muted");

      await page.click("#toggle"); // one real click
      await page.waitForTimeout(700);
      assert.equal(
        await frameState(),
        "unmuted",
        "one unmute click did not take — the context resumed but the gain stayed at zero"
      );

      await page.close();
    } finally {
      await strict.close();
    }
  });
});

describe("speech completion", () => {
  /** A second line for the same speaker stops the first where it stands, and the overlay reports that ending just like a natural end. */
  test("the overlay reports a line's end back up the socket", { timeout: 120_000 }, async () => {
    await platform.start("inst-duet");
    const page = await openOverlay(browser, platform.overlayUrl("inst-duet"));
    await waitForSpeakers(page, ["alpha", "bravo"]);

    assert.equal((await platform.press("inst-duet", "speakAlpha")).handled, true);
    await sampleSpeakers(page, ["alpha"], 500);
    assert.deepEqual(sentFrames(page), [], "nothing has ended yet, so nothing was reported");

    // The channel frees on the length estimate, well before the fixture's audio runs out, so this press arrives while the first line still plays.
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
