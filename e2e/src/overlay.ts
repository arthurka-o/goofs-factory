import { chromium, type Browser, type Page } from "playwright";

/** Read `element.style.transform`, not computed style: a CSS transition on that property makes computed style report the interpolation, not ours. */
export type Samples = Record<string, string[]>;

export async function launchBrowser(): Promise<Browser> {
  return chromium.launch({
    args: [
      // Without this flag, `play()` rejects and the host's catch drops the line as refused autoplay, silently losing the goof's speech.
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
}

/** Opens the overlay at OBS's canvas size and fails loudly on anything the page reports. */
export async function openOverlay(browser: Browser, url: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

  /** Functions passed to `page.evaluate` are serialized from esbuild output; its `__name` helper for anonymous functions is absent in the page and throws a ReferenceError. */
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

  /** Collect socket frames here, not in the test: the instance socket opens after mount, so a listener attached later races the connection. */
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

/** Sample all speakers in one call: series gathered over different spans of wall clock can differ for that reason alone. */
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
