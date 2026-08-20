import { chromium, type Browser, type Page } from "playwright";

/**
 * One sample of a speaker-bound element's inline transform, per animation frame.
 *
 * Read off `element.style.transform` rather than computed style on purpose: the component
 * writes the analyser's amplitude straight to the inline transform — deliberately, to keep a
 * per-frame React render out of an OBS Browser Source — and there is a CSS transition on the
 * same property, so computed style reports an interpolation of ours rather than ours.
 */
export type Samples = Record<string, string[]>;

export async function launchBrowser(): Promise<Browser> {
  return chromium.launch({
    args: [
      // Without this the overlay is silent, `play()` rejects, and the host's catch reads the
      // rejection as a refused autoplay and drops the line — which is indistinguishable from
      // the goof never speaking. OBS grants the same thing through its Browser Source.
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
}

/** Opens the overlay at OBS's canvas size and fails loudly on anything the page reports. */
export async function openOverlay(browser: Browser, url: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

  /**
   * Every function handed to `page.evaluate` is serialized to source and evaluated in the
   * page — but it is *this* file's source, which `tsx` has already run through esbuild with
   * `keepNames` on. esbuild rewrites any function whose name would otherwise be lost into a
   * call to its own `__name` helper, and that helper stays behind in Node. The page gets a
   * body referencing a global that does not exist there, and dies with a `ReferenceError`
   * naming nothing in this codebase.
   *
   * Supplied as `content` so it reaches the browser as the literal string written here rather
   * than going through the same transform and needing the same helper. Installed once per
   * page instead of hand-avoiding the construct in every sampler, which is the kind of rule
   * that holds until somebody writes the obvious thing.
   */
  await page.addInitScript({ content: "globalThis.__name = (fn) => fn;" });
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  page.on("requestfailed", (request) => {
    problems.push(`requestfailed: ${request.url()} ${request.failure()?.errorText}`);
  });
  Object.defineProperty(page, "problems", { value: problems });

  /**
   * Everything the page sends *up* the instance socket. There is exactly one such message —
   * a line reporting that it stopped playing — and it is the only part of the product where
   * the browser tells the runtime something rather than the other way around. Collected here
   * rather than in the test because the socket is opened by the view chunk after mount, so a
   * listener attached later races the connection.
   */
  const sent: string[] = [];
  page.on("websocket", (ws) => {
    // The instance socket only. Next's dev server holds an HMR socket open on the same page
    // and chatters constantly on it, which would drown the one frame this is here to see.
    if (!/\/goof\//.test(ws.url())) return;
    ws.on("framesent", (frame) => sent.push(frame.payload.toString()));
  });
  Object.defineProperty(page, "sentFrames", { value: sent });

  await page.goto(url, { waitUntil: "domcontentloaded" });
  return page;
}

/** Everything the page complained about, minus noise that belongs to the browser profile. */
export function pageProblems(page: Page): string[] {
  const problems = (page as unknown as { problems: string[] }).problems ?? [];
  return problems.filter(
    (p) => !p.includes("favicon.ico") && !p.includes("disconnected port object")
  );
}

/** Every frame the overlay sent back up its instance socket, newest last. */
export function sentFrames(page: Page): string[] {
  return (page as unknown as { sentFrames: string[] }).sentFrames ?? [];
}

/** Waits for every named speaker's element to be mounted by the view chunk. */
export async function waitForSpeakers(page: Page, speakers: string[]): Promise<void> {
  for (const speaker of speakers) {
    await page.waitForSelector(`[data-goof-speaker="${speaker}"]`, { timeout: 30_000 });
  }
}

/**
 * Samples every named speaker on the *same* animation frames.
 *
 * One sampler for all of them rather than one call each: the question these tests ask is
 * whether two speakers move differently, and series gathered over different spans of wall
 * clock could differ for that reason alone.
 */
export async function sampleSpeakers(
  page: Page,
  speakers: string[],
  durationMs: number
): Promise<Samples> {
  return page.evaluate(
    ({ speakers, durationMs }) => {
      const elements = speakers.map((speaker) => ({
        speaker,
        element: document.querySelector<HTMLElement>(`[data-goof-speaker="${speaker}"]`),
      }));
      const samples: Record<string, string[]> = {};
      for (const { speaker } of elements) samples[speaker] = [];

      const deadline = performance.now() + durationMs;
      return new Promise<Record<string, string[]>>((resolve) => {
        const tick = () => {
          for (const { speaker, element } of elements) {
            samples[speaker].push(element?.style.transform ?? "");
          }
          if (performance.now() >= deadline) resolve(samples);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    },
    { speakers, durationMs }
  );
}

/** `scale(1.234) translateY(-5px)` -> 1.234. Resting and unset both read as 1. */
export function scaleOf(transform: string): number {
  const match = /scale\(([\d.]+)\)/.exec(transform);
  return match ? Number(match[1]) : 1;
}

export function peakScale(series: string[]): number {
  return series.reduce((max, sample) => Math.max(max, scaleOf(sample)), 0);
}

export function distinctCount(series: string[]): number {
  return new Set(series).size;
}
