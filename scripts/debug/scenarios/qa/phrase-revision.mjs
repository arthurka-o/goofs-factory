// QA case phrase-revision: a nonvisual base, then an overlay-only visual revision.
// Reference: docs/Testing and Debugging Plan.md §8.3.

export const basePrompt = "Phrase revision";

export const revisionPrompt = "Show the phrase and countdown on stream.";

// The base goof id is slugify(basePrompt): "phrase-revision" in a fresh profile.
const GOOF_ID = "phrase-revision";

const ITEM =
  "Keep the game phrase, count down five seconds in the panel after a matching chat, and stop the stream once at zero when live mode is on.";

const ACCEPTANCE = `export const scenarios = [
  {
    id: "item-1",
    description: "Keep setGamePhrase as text and stop once at the deadline only in live mode.",
    seed: 1,
    steps: [
      { atMs: 0, expect: [
        { path: "phrase", equals: "banana" },
        { path: "live", equals: false },
        { path: "remaining", equals: 0 },
        { path: "revealed", equals: "" },
        { path: "stops", equals: 0 },
      ] },
      { atMs: 0, event: { type: "control", id: "set_game_phrase", value: "banana" }, expect: [
        { path: "phrase", equals: "banana" },
      ] },
      { atMs: 100, event: { type: "chat", message: { id: "idle-1", author: "alice", body: "apple" } }, expect: [
        { path: "revealed", equals: "" },
        { path: "remaining", equals: 0 },
        { path: "stops", equals: 0 },
      ] },
      { atMs: 200, event: { type: "control", id: "set_live_mode", value: true }, expect: [
        { path: "live", equals: true },
      ] },
      { atMs: 300, event: { type: "chat", message: { id: "idle-2", author: "bob", body: "banana split" } }, expect: [
        { path: "revealed", equals: "" },
        { path: "remaining", equals: 0 },
        { path: "stops", equals: 0 },
      ] },
      { atMs: 5300, expect: [
        { path: "revealed", equals: "" },
        { path: "remaining", equals: 0 },
        { path: "stops", equals: 0 },
      ] },
      { atMs: 5400, event: { type: "chat", message: { id: "match-1", author: "carol", body: "banana" } }, expect: [
        { path: "revealed", equals: "banana" },
        { path: "remaining", equals: 5 },
        { path: "stops", equals: 0 },
      ] },
      { atMs: 6400, expect: [{ path: "remaining", equals: 4 }, { path: "stops", equals: 0 }] },
      { atMs: 7400, expect: [{ path: "remaining", equals: 3 }, { path: "stops", equals: 0 }] },
      { atMs: 8400, expect: [{ path: "remaining", equals: 2 }, { path: "stops", equals: 0 }] },
      { atMs: 9400, expect: [{ path: "remaining", equals: 1 }, { path: "stops", equals: 0 }] },
      { atMs: 10399, expect: [{ path: "remaining", equals: 1 }, { path: "stops", equals: 0 }] },
      { atMs: 10400, expect: [{ path: "remaining", equals: 0 }, { path: "stops", equals: 1 }] },
      { atMs: 20000, expect: [{ path: "remaining", equals: 0 }, { path: "stops", equals: 1 }] },
      { atMs: 20001, event: { type: "control", id: "set_live_mode", value: false }, expect: [
        { path: "live", equals: false },
      ] },
      { atMs: 20100, event: { type: "chat", message: { id: "match-2", author: "dave", body: "banana" } }, expect: [
        { path: "revealed", equals: "banana" },
        { path: "remaining", equals: 5 },
      ] },
      { atMs: 25100, expect: [{ path: "remaining", equals: 0 }, { path: "stops", equals: 1 }] },
      { atMs: 30000, expect: [{ path: "remaining", equals: 0 }, { path: "stops", equals: 1 }] },
    ],
  },
];
`;

// The seeded contract keeps the legacy camelCase event spelling; the host aligns it on revision.
const LEGACY_ACCEPTANCE = ACCEPTANCE.replaceAll("set_game_phrase", "setGamePhrase");

const CONTROLS = `export const controls = [
  { id: "set_game_phrase", label: "Game phrase", kind: "text", default: "banana" },
  { id: "set_live_mode", label: "Live mode", kind: "toggle", default: false },
];
`;

const STATE = `export type State = {
  phrase: string;
  live: boolean;
  remaining: number;
  revealed: string;
  stops: number;
};

export const stateContract = {
  id: "phrase-revision",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["phrase", "live", "remaining", "revealed", "stops"],
    properties: {
      phrase: { type: "string", maxLength: 64 },
      live: { type: "boolean" },
      remaining: { type: "integer", minimum: 0, maximum: 100 },
      revealed: { type: "string", maxLength: 64 },
      stops: { type: "integer", minimum: 0, maximum: 1000 },
    },
  },
};

export function hydrate(raw: Partial<State>): State {
  return {
    phrase: raw.phrase ?? "banana",
    live: raw.live ?? false,
    remaining: raw.remaining ?? 0,
    revealed: raw.revealed ?? "",
    stops: raw.stops ?? 0,
  };
}
`;

const LOGIC = `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";
import { hydrate } from "./state";

const COUNTDOWN_ID = "phrase-countdown";
const STEP_MS = 1000;

export default defineGoof<State>({
  name: "phrase-revision",
  initialState: { phrase: "banana", live: false, remaining: 0, revealed: "", stops: 0 },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      const state = hydrate(ctx.state);
      if (event.type === "control") {
        if (event.id === "set_game_phrase" && typeof event.value === "string") {
          state.phrase = event.value.slice(0, 64);
        } else if (event.id === "set_live_mode") {
          state.live = event.value === true;
        } else {
          continue;
        }
      } else if (event.type === "chat") {
        if (event.message.body !== state.phrase) continue;
        state.revealed = state.phrase;
        state.remaining = 5;
        ctx.clock.schedule(COUNTDOWN_ID, STEP_MS);
      } else if (event.type === "timer") {
        if (event.id !== COUNTDOWN_ID || state.remaining === 0) continue;
        state.remaining = Math.max(0, state.remaining - 1);
        if (state.remaining > 0) {
          ctx.clock.schedule(COUNTDOWN_ID, STEP_MS);
        } else if (state.live) {
          try {
            const result = await ctx.obs.stopStream();
            if (result.ok) state.stops += 1;
          } catch {
            state.stops = 0;
          }
        }
      } else {
        continue;
      }
      await ctx.setState({ ...state });
    }
  },
});
`;

const PANEL = `import { ui } from "@goofs/goof-sdk/panel";

export default function Panel() {
  return (
    <ui.screen title="Phrase Revision">
      <ui.column gap="sm">
        <ui.stat label="Phrase" bind="state.phrase" />
        <ui.stat label="Seconds left" bind="state.remaining" />
        <ui.text id="live" value="Live mode" bind="state.live" />
        <ui.text id="revealed" value="On stream" bind="state.revealed" />
      </ui.column>
    </ui.screen>
  );
}
`;

const VIEW = `import { Anchor, Card, Row, Stage, Text } from "@goofs/overlay-primitives";
import type { State } from "./state";

export default function View({ state }: { state: State }) {
  if (!state.revealed || state.remaining === 0) return null;
  return (
    <Stage width={1280} height={720}>
      <Anchor to="center">
        <Card padding="lg" accentBar="accent">
          <Row gap="lg" align="center">
            <Text size="xxl" weight="bold">{state.revealed}</Text>
            <Text size="xxl" color="accent" tabular>{String(state.remaining)}</Text>
          </Row>
        </Card>
      </Anchor>
    </Stage>
  );
}
`;

const GOOF_JSON =
  JSON.stringify(
    {
      id: GOOF_ID,
      name: "Phrase Revision",
      description: "Reveals a secret phrase with a five-second countdown and stops the stream once when live mode is on.",
      version: "0.1.0",
      author: "Goofs Factory",
      license: "MIT",
      entry: "logic.ts",
      state: "state.ts",
      controls: "controls.ts",
      view: "view.tsx",
      panel: "panel.tsx",
      permissions: [{ action: "obs.stream.stop", resource: "obs/stream", effect: "allow" }],
      integrations: ["obs"],
      scenarios: ["logic.test.ts"],
    },
    null,
    2,
  ) + "\n";

export const creation = {
  interpret: [
    {
      outcome: "contract",
      name: "Phrase Revision",
      reason: "",
      viewerOverlay: false,
      items: [{ text: ITEM, outward: true }],
    },
    {
      outcome: "delta",
      reply: "I will show the phrase and countdown on stream, without changing the rules.",
      viewerOverlay: true,
      changes: [],
      removals: [],
      additions: [],
    },
  ],
  acceptance: [{ source: ACCEPTANCE }, { source: LEGACY_ACCEPTANCE }],
};

export const agent = [
  {
    tool_calls: [
      { tool: "write_file", path: "goof.json", content: GOOF_JSON },
      { tool: "write_file", path: "state.ts", content: STATE },
      { tool: "write_file", path: "controls.ts", content: CONTROLS },
      { tool: "write_file", path: "logic.ts", content: LOGIC },
      { tool: "write_file", path: "panel.tsx", content: PANEL },
      { tool: "finish", summary: "built the phrase countdown with a live-gated stream stop", caveats: [] },
    ],
  },
  {
    tool_calls: [
      { tool: "write_file", path: "view.tsx", content: VIEW },
      { tool: "finish", summary: "shown the phrase and countdown on stream", caveats: [] },
    ],
  },
];
