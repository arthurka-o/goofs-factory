import { deepStrictEqual } from "node:assert";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { openOverlayPage } from "../../scripts/debug/overlay.mjs";
import { launchBrowser, prepareBrowserEnv } from "../lib/browser.mjs";
import { startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, assertNoOverflow, tempDir, waitFor } from "../lib/util.mjs";
import { manualBingo, writeScripts } from "./creation-flow.mjs";

const counter = {
  name: "Score Counter",
  idea: "Add and subtract points, then reset the score without changing the round.",
  test: `export const scenarios = [{
    id: "item-1", description: "Adjust the score and reset it", seed: 1,
    steps: [
      { atMs: 0, event: { type: "control", id: "add", value: true }, expect: [{ path: "score", equals: 1 }] },
      { atMs: 100, event: { type: "control", id: "subtract", value: true }, expect: [{ path: "score", equals: 0 }] },
      { atMs: 200, event: { type: "control", id: "add", value: true }, expect: [{ path: "score", equals: 1 }] },
      { atMs: 300, event: { type: "control", id: "reset", value: true }, expect: [{ path: "score", equals: 0 }] }
    ]
  }];`,
  files: {
    "controls.ts": `export const controls = [
      { id: "add", label: "Add point", kind: "button" },
      { id: "subtract", label: "Subtract point", kind: "button" },
      { id: "reset", label: "Reset", kind: "button" }
    ];`,
    "logic.ts": `import { defineGoof } from "@goofs/goof-sdk";
    import type { State } from "./state";
    export default defineGoof<State>({
      name: "score-counter",
      initialState: { score: 0, label: "Round one", active: true },
      async run(ctx) {
        for (;;) {
          const event = await ctx.nextEvent();
          if (!event) break;
          if (event.type !== "control") continue;
          if (event.id === "add") await ctx.setState({ score: ctx.state.score + 1 });
          if (event.id === "subtract") await ctx.setState({ score: Math.max(0, ctx.state.score - 1) });
          if (event.id === "reset") await ctx.setState({ score: 0 });
        }
      }
    });`,
    "view.tsx": `import { Text } from "@goofs/overlay-primitives";
    import type { State } from "./state";
    export default function View({ state }: { state: State }) {
      return <Text>{state.label + " · Score: " + state.score}</Text>;
    }`,
    "panel.tsx": `import { ui } from "@goofs/goof-sdk/panel";
    export default function Panel() {
      return <ui.screen title="Score Counter">
        <ui.stat label="Score" bind="state.score" />
        <ui.row>
          <ui.button label="Add point" action="action.add" />
          <ui.button label="Subtract point" action="action.subtract" />
          <ui.button label="Reset" action="action.reset" />
        </ui.row>
      </ui.screen>;
    }`,
  },
};

const bingo = {
  ...manualBingo,
  files: {
    ...manualBingo.files,
    "panel.tsx": `import { ui } from "@goofs/goof-sdk/panel";
    export default function Panel() {
      return <ui.screen title="Chat Bingo">
        <ui.row>
          <ui.button label="Pick first" action="action.pick" value="first" />
          <ui.button label="Pick second" action="action.pick" value="second" />
        </ui.row>
        <ui.text bind="state.selected" />
        <ui.row>
          <ui.button label="Mark square" action="action.mark" />
          <ui.button label="Reset board" action="action.reset" />
        </ui.row>
      </ui.screen>;
    }`,
  },
};

async function generate(d, idea) {
  const { id: jobId } = await d.rpc("creation.start", { description: idea });
  const stage = async expected => {
    const job = await waitFor(async () => {
      const current = await d.rpc("creation.get", { jobId });
      return [expected, "failed", "blocked", "cancelled"].includes(current.stage) ? current : null;
    }, { label: expected, timeout: 90000, interval: 200 });
    assertEqual(job.stage, expected, job.error?.tag ?? expected);
    return job;
  };
  await stage("awaiting_contract");
  await d.rpc("creation.approve", { jobId });
  const done = await stage("done");
  assert(done.result.verification.ok, "the generated panel passed the staged verifier");
  return done.result.goofId;
}

async function rehearse(browser, { name, idea, item = idea, test, files }, exercise) {
  const profile = tempDir("goofs-e2e-panel-");
  const env = writeScripts(profile, {
    interpret: [{ outcome: "contract", name, reason: "", items: [{ text: item, outward: false }], viewerOverlay: true }],
    acceptance: [{ source: test }],
  }, [{
    tool_calls: [
      ...Object.entries(files).map(([path, content]) => ({ tool: "write_file", path, content })),
      { tool: "finish", summary: "Built " + name, caveats: [] },
    ],
  }]);
  const d = await startDesktop({ profile, env });
  const button = (s, name) => s.elements.find(e => e.role === "button" && e.name === name && !e.disabled);
  const screen = (label, check) => waitFor(async () => {
    const s = await d.rpc("ui.snapshot", { waitMs: 120 });
    return check(s) ? s : null;
  }, { label, timeout: 20000, interval: 100 });
  const click = async name => {
    const s = await screen(name, s => button(s, name));
    await d.rpc("ui.click", { target: "path:" + button(s, name).path });
  };
  try {
    const goofId = await generate(d, idea);
    await d.rpc("ui.start");
    await d.rpc("ui.resize", { width: 1280, height: 800 });
    await click("Library");
    await click("Open " + name);
    const started = await screen(name + " rehearsal", s => s.rehearsal?.goofId === goofId);
    const { id } = started.rehearsal;
    const key = JSON.parse(readFileSync(join(profile, "service.json"))).install_capability;
    const url = `${d.ready.url}/obs/${id}?key=${key}`;
    const overlay = await openOverlayPage(browser, url, { secrets: [key] });
    assert(overlay.ready && !overlay.overlayError, name + " private preview loaded");
    const out = process.env.GOOFS_PANEL_FRAMES ?? profile;
    mkdirSync(out, { recursive: true });
    const frame = async (label, expected, ...texts) => {
      await waitFor(async () => {
        const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
        const html = await response.text();
        const config = JSON.parse(html.match(/id="goofs-overlay-config">([^<]+)<\/script>/)[1]);
        deepStrictEqual(config.initialState, expected);
        return true;
      }, { label, interval: 100 });
      const view = overlay.page.frameLocator("iframe");
      for (const text of texts) await view.getByText(text, { exact: true }).waitFor({ state: "visible" });
      await overlay.page.screenshot({ path: join(out, label + ".png"), omitBackground: true });
      assertEqual(overlay.errors, [], label + " browser errors");
    };
    const reopen = async control => {
      await click("Live");
      const live = await screen("idle Live tab", s => button(s, "Start"));
      assert(!live.elements.some(e => e.role === "button" && e.name === control),
        control + " is absent, not just disabled, before starting Live");
      await click("Rehearse");
      const back = await screen("same panel restored", s => s.rehearsal?.id === id && button(s, control));
      assertNoOverflow(back, name);
    };
    const chat = async (value, count) => {
      await d.rpc("ui.setInput", { key: "practice.message", value });
      await click("Send test message");
      await screen("suggestion " + count, s => s.rehearsal?.messages === count);
    };
    await exercise({ click, frame, reopen, chat });
    assertEqual((await d.rpc("instances.list")).instances, [], "rehearsal never starts a live instance");
    await overlay.page.close();
  } finally {
    await d.close();
  }
}

export default async function run() {
  prepareBrowserEnv();
  const browser = await launchBrowser();
  try {
    await rehearse(browser, counter, async ({ click, frame, reopen }) => {
      const score = (label, score) => frame("counter-" + label, { score, label: "Round one", active: true }, "Round one · Score: " + score);
      await score("before", 0);
      await click("Add point");
      await score("added", 1);
      await click("Add point");
      await score("twice", 2);
      await click("Subtract point");
      await score("subtracted", 1);
      await reopen("Reset");
      await score("reopened", 1);
      await click("Reset");
      await score("reset", 0);
    });
    await rehearse(browser, bingo, async ({ click, frame, reopen, chat }) => {
      const suggestions = ["cat jumps", "dog naps"];
      const board = (label, selected, marked, items = suggestions) => frame("bingo-" + label,
        { suggestions: items, selected, marked }, selected || "waiting for a pick", marked ? "marked" : "unmarked");
      await chat(suggestions[0], 1);
      await chat(suggestions[1], 2);
      await board("before", "", false);
      await click("Pick first");
      await board("first", suggestions[0], false);
      await click("Pick second");
      await board("second", suggestions[1], false);
      await reopen("Mark square");
      await board("reopened", suggestions[1], false);
      await click("Mark square");
      await board("marked", suggestions[1], true);
      await click("Reset board");
      await board("reset", "", false, []);
    });
  } finally {
    await browser.close();
  }
}
