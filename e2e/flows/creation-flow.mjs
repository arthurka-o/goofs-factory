import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runCreation } from "../../scripts/debug/creation.mjs";
import { linkProfileResources, startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, assertNoOverflow, expectRpcError, sha256Hex, tempDir, waitFor } from "../lib/util.mjs";

const PROMPT_ITEM = "When a viewer chats, the goof raises its score by one.";

export const TWO_CHAT_TEST = `export const scenarios = [
  {
    id: "item-1",
    description: "Each chat message raises the score by one.",
    seed: 1,
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "m1", author: "alice", body: "hello" } },
        expect: [{ path: "score", equals: 1 }],
      },
      {
        atMs: 100,
        event: { type: "chat", message: { id: "m2", author: "bob", body: "yo" } },
        expect: [{ path: "score", equals: 2 }],
      },
    ],
  },
];
`;

export const FIXED_LOGIC = `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "chat-score",
  initialState: { score: 0, label: "idle", active: false },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "chat") {
        await ctx.setState({ score: ctx.state.score + 1, label: "counting", active: true });
      }
    }
  },
});
`;


const MALFORMED_LOGIC = `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

function initialActive(): boolean {
  return false;
}

export default defineGoof<State>({
  name: "chat-score",
  initialState: { score: 0, label: "idle", active: initialActive() },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "chat") {
        await ctx.setState({ score: ctx.state.score + 1, label: "counting", active: true });
      }
    }
  },
});
`;

const ITEM1_BODY = `{
    id: "item-1",
    description: "Each chat message raises the score by one.",
    seed: 1,
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "m1", author: "alice", body: "hello" } },
        expect: [{ path: "score", equals: 1 }],
      },
      {
        atMs: 100,
        event: { type: "chat", message: { id: "m2", author: "bob", body: "yo" } },
        expect: [{ path: "score", equals: 2 }],
      },
    ],
  }`;

const BASE_REVISION_TEST = `export const scenarios = [
  ${ITEM1_BODY},
  {
    id: "item-2",
    description: "A chat marks the goof active.",
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "msg", author: "bob", body: "hello" } },
        expect: [{ path: "active", equals: true }],
      },
    ],
  },
  {
    id: "item-3",
    description: "A first chat raises the score to one.",
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "msg", author: "bob", body: "hello" } },
        expect: [{ path: "score", equals: 1 }],
      },
    ],
  },
];
`;

const REVISION_PROPOSED = `export const scenarios = [
  ${ITEM1_BODY},
  {
    id: "item-2",
    description: "A hello chat sets the label to alive.",
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "msg", author: "bob", body: "hello" } },
        expect: [{ path: "label", equals: "alive" }],
      },
    ],
  },
  {
    id: "item-4",
    description: "A reset chat clears the score.",
    seed: 1,
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "m1", author: "alice", body: "hello" } },
        expect: [{ path: "score", equals: 1 }],
      },
      {
        atMs: 100,
        event: { type: "chat", message: { id: "m2", author: "alice", body: "reset" } },
        expect: [{ path: "score", equals: 0 }],
      },
    ],
  },
];
`;

const REVISION_TAMPERED_TEST = REVISION_PROPOSED.replace(
  'expect: [{ path: "score", equals: 1 }]',
  'expect: [{ path: "score", equals: 9 }]'
);

const REVISION_ALLOWED_TEST = REVISION_PROPOSED.replace(
  'expect: [{ path: "label", equals: "alive" }]',
  'expect: [{ path: "label", equals: "alive" }, { path: "active", equals: true }]'
);

const REVISION_BASE_LOGIC = `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "chat-score",
  initialState: { score: 0, label: "idle", active: false },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "chat") {
        await ctx.setState({ score: ctx.state.score + 1, label: "counting", active: true });
      }
    }
  },
});
`;

const REVISION_LOGIC = `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "chat-score",
  initialState: { score: 0, label: "idle", active: false },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "chat") {
        if (event.message.body === "reset") {
          await ctx.setState({ score: 0, label: "idle", active: true });
        } else {
          await ctx.setState({ score: ctx.state.score + 1, label: "counting", active: true });
        }
        if (event.message.body === "hello") await ctx.setState({ active: true, label: "alive" });
      }
    }
  },
});
`;


const REVISION_UI_TEST = `export const scenarios = [
  {
    id: "item-1",
    description: "Each chat raises the score by two.",
    seed: 1,
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "m1", author: "alice", body: "hello" } },
        expect: [{ path: "score", equals: 2 }],
      },
    ],
  },
];
`;

const REVISION_UI_LOGIC = `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "chat-score",
  initialState: { score: 0, label: "idle", active: false },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "chat") {
        await ctx.setState({ score: ctx.state.score + 2, label: "counting", active: true });
      }
    }
  },
});
`;

const BINGO_ITEM_TEXT = "Two chat suggestions wait until I pick the second for a square, mark it, then reset.";
const BINGO_GOOF_ID = "pick-a-chat-bingo-square";
const BINGO_TEST = `export const scenarios = [
  {
    id: "item-1",
    description: "Chat suggestions stay unpicked until the host picks the second, marks it, and resets.",
    seed: 1,
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "s1", author: "alice", body: "cat jumps" } },
        expect: [
          { path: "suggestions", equals: ["cat jumps"] },
          { path: "selected", equals: "" },
          { path: "marked", equals: false },
        ],
      },
      {
        atMs: 100,
        event: { type: "chat", message: { id: "s2", author: "bob", body: "dog naps" } },
        expect: [
          { path: "suggestions", equals: ["cat jumps", "dog naps"] },
          { path: "selected", equals: "" },
          { path: "marked", equals: false },
        ],
      },
      {
        atMs: 200,
        event: { type: "control", id: "pick", value: "second" },
        expect: [
          { path: "selected", equals: "dog naps" },
          { path: "marked", equals: false },
        ],
      },
      {
        atMs: 300,
        event: { type: "control", id: "mark", value: true },
        expect: [
          { path: "selected", equals: "dog naps" },
          { path: "marked", equals: true },
        ],
      },
      {
        atMs: 400,
        event: { type: "control", id: "reset", value: true },
        expect: [
          { path: "suggestions", equals: [] },
          { path: "selected", equals: "" },
          { path: "marked", equals: false },
        ],
      },
    ],
  },
];
`;

const BINGO_STATE = `export type State = {
  suggestions: string[];
  selected: string;
  marked: boolean;
};

export const stateContract = {
  id: "pick-a-chat-bingo-square",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["suggestions", "selected", "marked"],
    properties: {
      suggestions: { type: "array", items: { type: "string", maxLength: 64 } },
      selected: { type: "string", maxLength: 64 },
      marked: { type: "boolean" },
    },
  },
};
`;

const BINGO_CONTROLS = `export const controls = [
  { id: "pick", label: "Pick suggestion", kind: "select", options: ["first", "second"], default: "first" },
  { id: "mark", label: "Mark square", kind: "button" },
  { id: "reset", label: "Reset board", kind: "button" },
];
`;

const BINGO_LOGIC = `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "chat-bingo",
  initialState: { suggestions: [], selected: "", marked: false },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "chat") {
        const body = event.message.body.slice(0, 64);
        const suggestions = [...ctx.state.suggestions, body].slice(-8);
        await ctx.setState({ suggestions });
      } else if (event.type === "control") {
        if (event.id === "pick") {
          const index = event.value === "second" ? 1 : event.value === "first" ? 0 : -1;
          if (index >= 0) {
            const suggestions = ctx.state.suggestions;
            await ctx.setState({ selected: suggestions[index] ?? "" });
          }
        } else if (event.id === "mark") {
          if (event.value === true && ctx.state.selected !== "") {
            await ctx.setState({ marked: true });
          }
        } else if (event.id === "reset") {
          await ctx.setState({ suggestions: [], selected: "", marked: false });
        }
      }
    }
  },
});
`;

const BINGO_VIEW = `import { Stack, Text } from "@goofs/overlay-primitives";
import type { State } from "./state";

export default function View({ state }: { state: State }) {
  return (
    <Stack direction="column" gap="sm">
      <Text>{state.selected || "waiting for a pick"}</Text>
      <Text>{state.marked ? "marked" : "unmarked"}</Text>
    </Stack>
  );
}
`;

const BINGO_PANEL = `import { ui } from "@goofs/goof-sdk/panel";

export default function Panel() {
  return (
    <ui.screen title="Chat Bingo">
      <ui.column gap="sm">
        <ui.text id="selected" value="Selected square" bind="state.selected" />
        <ui.text id="marked" value="Marked" bind="state.marked" />
        <ui.row gap="sm">
          <ui.button id="mark" label="Mark square" action="action.mark" />
          <ui.button id="reset" label="Reset board" action="action.reset" />
        </ui.row>
      </ui.column>
    </ui.screen>
  );
}
`;

const NARROW_REQUEST = "Read my chat out loud and describe what is on my screen while I stream";
const NARROW_REASON =
  "Reading your chat is something this goof can do safely, because it only uses messages that are already arriving for the stream. Looking at your screen is a different matter, since it would need a new screen-capture capability to inspect windows on your computer. This app does not grant that kind of access from a goof description alone, so I can only build the chat part right now.";
const NARROW_DROPPED =
  "watching my screen while I stream, keeping a running note of which window is visible, and using those notes to answer questions from chat";
const NARROW_BUILDABLE =
  "When a viewer sends a chat message, the goof reads it aloud in a natural voice and raises its score by one. It keeps the latest score and the most recent message in its panel so you can see what it heard.";
const LAYOUT_TOLERANCE = 0.75;

function narrowAnswer() {
  return {
    outcome: "narrow",
    reason: NARROW_REASON,
    dropped: NARROW_DROPPED,
    buildable: NARROW_BUILDABLE,
    items: [],
  };
}

// Rune ElementInfo exports target as [x, y, width, height] and inset as [left, top, right, bottom].
function elementTargetBounds(element) {
  const [x, y, width, height] = element.target;
  return { x0: x, y0: y, x1: x + width, y1: y + height };
}

function elementContentBounds(element) {
  const target = elementTargetBounds(element);
  const [left, top, right, bottom] = element.inset;
  return {
    x0: target.x0 + left,
    y0: target.y0 + top,
    x1: target.x1 - right,
    y1: target.y1 - bottom,
  };
}

function hasElementKey(snapshot, key) {
  return Array.isArray(snapshot.elements) && snapshot.elements.some((element) => element.key === key);
}

function isElementWithin(snapshot, ancestor, element) {
  const byIndex = new Map(snapshot.elements.map((row) => [row.index, row]));
  let current = element;
  const seen = new Set();
  while (current) {
    if (current.index === ancestor.index) return true;
    if (seen.has(current.index)) return false;
    seen.add(current.index);
    if (current.parent === null || current.parent === undefined) return false;
    current = byIndex.get(current.parent);
  }
  return false;
}

function narrowElement(snapshot, key) {
  assert(Array.isArray(snapshot.elements), "the narrow outcome snapshot carries elements");
  const element = snapshot.elements.find((row) => row.key === key);
  assert(element, "the narrow outcome snapshot has element key " + key);
  return element;
}

function cardElement(snapshot, card, key) {
  const element = snapshot.elements.find(
    (row) => row.key === key && isElementWithin(snapshot, card, row)
  );
  assert(element, "the narrow outcome card contains element key " + key);
  return element;
}

function cardAction(snapshot, card, actionLabel) {
  return snapshot.elements.find(
    (element) =>
      isElementWithin(snapshot, card, element) &&
      element.role === "button" &&
      (element.name === actionLabel || element.label === actionLabel)
  );
}

function assertBoundsWithin(inner, outer, message) {
  assert(
    inner.x0 >= outer.x0 - LAYOUT_TOLERANCE &&
      inner.y0 >= outer.y0 - LAYOUT_TOLERANCE &&
      inner.x1 <= outer.x1 + LAYOUT_TOLERANCE &&
      inner.y1 <= outer.y1 + LAYOUT_TOLERANCE,
    message + " (inner " + JSON.stringify(inner) + ", outer " + JSON.stringify(outer) + ")"
  );
}

function assertTextFitsCard(card, element, label, multiline) {
  assert(element.wrap === true, label + " wraps its text");
  assert(element.truncate === false, label + " is not truncated");
  assert(element.textCut === false, label + " is not cut");
  assert(!element.text.includes("\u2026") && !element.text.trim().endsWith("..."), label + " shows no ellipsis");
  assert(
    Array.isArray(element.textSize) &&
      element.textSize.length === 2 &&
      element.textSize.every(Number.isFinite) &&
      element.textSize[0] > 0 &&
      element.textSize[1] > 0,
    label + " reports a laid-out textSize: " + JSON.stringify(element.textSize)
  );
  const [textWidth, textHeight] = element.textSize;
  const content = elementContentBounds(element);
  const cardContent = elementContentBounds(card);
  const target = elementTargetBounds(element);
  assert(
    textWidth <= content.x1 - content.x0 + LAYOUT_TOLERANCE,
    label + " text width " + textWidth + " fits its content width " + (content.x1 - content.x0)
  );
  assert(
    textHeight <= content.y1 - content.y0 + LAYOUT_TOLERANCE,
    label + " text height " + textHeight + " fits its content height " + (content.y1 - content.y0)
  );
  assertBoundsWithin(target, cardContent, label + " target fits inside card content bounds");
  assertBoundsWithin(content, cardContent, label + " content fits inside card content bounds");
  if (multiline) {
    assert(textHeight > 24, label + " spans multiple lines at narrow width (height " + textHeight + ")");
  }
}

function assertNarrowOutcomeCard(snapshot, label, narrowWidth) {
  assert(snapshot.screen === "Workbench", label + " shows the Workbench");
  const card = narrowElement(snapshot, "creation-narrow-card");
  const reason = cardElement(snapshot, card, "creation-narrow-reason");
  const dropped = cardElement(snapshot, card, "creation-narrow-dropped");
  assert(reason.text === NARROW_REASON, label + " shows the full reason");
  assert(dropped.text.includes(NARROW_DROPPED), label + " shows the full dropped clause");
  assert(!dropped.text.includes("\u2026"), label + " dropped clause has no ellipsis");
  const buildable = snapshot.elements.find(
    (element) => element.text === NARROW_BUILDABLE && isElementWithin(snapshot, card, element)
  );
  assert(buildable, label + " shows the full buildable request inside the narrow card");
  const cardTarget = elementTargetBounds(card);
  assert(
    cardTarget.x0 >= -LAYOUT_TOLERANCE && cardTarget.x1 <= snapshot.viewport.width + LAYOUT_TOLERANCE,
    label + " card fits the viewport width"
  );
  if (narrowWidth) {
    assert(snapshot.viewport.width < 760, label + " uses a supported narrow width");
  }
  assertTextFitsCard(card, reason, label + " reason", narrowWidth);
  assertTextFitsCard(card, dropped, label + " dropped", narrowWidth);
  assertTextFitsCard(card, buildable, label + " buildable", narrowWidth);
  const cardContent = elementContentBounds(card);
  for (const actionLabel of ["Cancel", "Use that instead"]) {
    const action = cardAction(snapshot, card, actionLabel);
    assert(action, label + " has the " + actionLabel + " action inside the card");
    assert(action.focusable === true && action.disabled === false, label + " " + actionLabel + " is enabled and focusable");
    const bounds = elementTargetBounds(action);
    assertBoundsWithin(bounds, cardContent, label + " " + actionLabel + " fits inside card content bounds");
    assert(
      bounds.x0 >= -LAYOUT_TOLERANCE && bounds.x1 <= snapshot.viewport.width + LAYOUT_TOLERANCE,
      label + " " + actionLabel + " fits the viewport width"
    );
    assert(
      Array.isArray(action.visible) &&
        action.visible.length === 4 &&
        action.visible.every(Number.isFinite) &&
        action.visible[2] >= -LAYOUT_TOLERANCE &&
        action.visible[3] >= -LAYOUT_TOLERANCE,
      label + " " + actionLabel + " reports its clipped visible area"
    );
  }
  assertNoOverflow(snapshot, label, "creation-narrow-card");
}

function contractAnswer(items = [{ text: PROMPT_ITEM, outward: false }], name = "Score Counter") {
  return { outcome: "contract", name, reason: "", items };
}

export function writeScripts(profile, creation, agent) {
  const creationPath = join(profile, "creation-script.json");
  const agentPath = join(profile, "agent-script.json");
  if (creation) writeFileSync(creationPath, JSON.stringify(creation, null, 2));
  if (agent) writeFileSync(agentPath, JSON.stringify(agent, null, 2));
  return {
    GOOFS_TEST_CREATION_SCRIPT: creationPath,
    GOOFS_TEST_AGENT_SCRIPT: agentPath,
  };
}

export function scoreFixture() {
  return { contract: contractAnswer(), tests: TWO_CHAT_TEST, logic: FIXED_LOGIC };
}

export function scoreBuildScripts(profile, delayMs, view) {
  const contract = { ...contractAnswer(), viewerOverlay: !!view };
  return writeScripts(profile, { interpret: [contract], acceptance: [{ source: TWO_CHAT_TEST }] }, [{
    delayMs,
    tool_calls: [
      { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC },
      ...(view ? [{ tool: "write_file", path: "view.tsx", content: view }] : []),
      { tool: "finish", summary: "built the counter", caveats: [] },
    ],
  }]);
}

async function waitStage(desktop, jobId, stages, timeout = 30000) {
  const wanted = new Set(Array.isArray(stages) ? stages : [stages]);
  return waitFor(async () => {
    const job = await desktop.rpc("creation.get", { jobId });
    return wanted.has(job.stage) ? job : null;
  }, { timeout, label: "stage " + [...wanted].join("/") });
}

async function withDesktop(creation, agent, fn) {
  const profile = tempDir("goofs-e2e-creation-flow-");
  const env = writeScripts(profile, creation, agent);
  env.GOOFS_TEST_INSTALL_BARRIER = join(profile, "editing");
  const desktop = await startDesktop({ profile, env });
  try {
    return await fn(desktop, profile);
  } finally {
    if (desktop) await desktop.close();
  }
}

async function caseInterpretAndEdits() {
  await withDesktop(
    {
      interpret: [
        {
          outcome: "contract", items: [],
        },
        {
          expectPrompt: ["previous answer was rejected"],
          outcome: "narrow",
          reason: "Reading chat is possible; reading the screen is not.",
          dropped: "read my screen",
          buildable: "When a viewer chats, read it aloud.",
          items: [],
        },
        contractAnswer([
          { text: PROMPT_ITEM, outward: false },
          { text: "The goof remembers its score after a restart.", outward: false },
        ]),
        { outcome: "blocked", reason: "The request runs on the streamer's behalf without consent.", missing: "twitch.chat.send", items: [] },
      ],
      delta: [
        {
          outcome: "contract",
          items: [
            { id: "item-2", text: "The goof remembers its score after a restart.", outward: false, problem: "say what survives: score or history" },
            { id: "item-3", text: "The goof posts a notice in chat.", outward: true, problem: "" },
          ],
        },
        {
          outcome: "contract",
          items: [
            { id: "item-2", text: "The goof remembers its score after a restart.", outward: true, problem: "" },
            { id: "item-3", text: "The goof posts a notice in chat.", outward: false, problem: "" },
          ],
        },
      ],
    },
    null,
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "Read chat aloud and read my screen" });
      const parked = await waitStage(desktop, started.id, "blocked");
      assert(parked.result.outcome === "narrow" && parked.result.buildable === "When a viewer chats, read it aloud.", "a narrow request parks with a buildable description");
      const trace = await desktop.rpc("creation.events", { jobId: started.id });
      assertEqual(trace.events.filter(e => e.kind === "interpret_rejected").length, 1, "invalid initial answer gets one correction before review");
      const narrowed = await desktop.rpc("creation.narrow", { jobId: started.id });
      assert(narrowed.stage === "interpreting" && narrowed.description === "When a viewer chats, read it aloud.", "choosing narrow rewrites the request and re-interprets");
      const ready = await waitStage(desktop, started.id, "awaiting_contract");
      assertEqual(ready.contract.items.map((item) => item.id), ["item-1", "item-2"], "interpret assigns stable item ids");
      assert(ready.contract.name === "Score Counter", "interpret returns a short goof name");

      const blockedEdit = await desktop.rpc("creation.edit", {
        jobId: started.id,
        items: [
          { id: "item-1", text: PROMPT_ITEM, outward: false },
          { id: "item-2", text: "The goof remembers its score after a restart.", outward: true },
          { text: "The goof posts a notice in chat.", outward: true },
        ],
      });
      assert(blockedEdit.problems.length === 1 && blockedEdit.problems[0].id === "item-2", "a parked delta returns per-item problems");
      assert(blockedEdit.contract.revision === 1 && blockedEdit.changedIds.length === 0, "a parked edit does not bump the revision");
      const afterParked = await desktop.rpc("creation.get", { jobId: started.id });
      assert(afterParked.result.outcome === "parked" && afterParked.contract.revision === 1, "the job records the parked edit without saving it");

      const cleanEdit = await desktop.rpc("creation.edit", {
        jobId: started.id,
        items: [
          { id: "item-1", text: PROMPT_ITEM, outward: false },
          { id: "item-2", text: "The goof remembers its score after a restart.", outward: true },
          { text: "The goof posts a notice in chat.", outward: true },
        ],
      });
      assert(cleanEdit.contract.revision === 2 && cleanEdit.changedIds.length === 1 && cleanEdit.addedIds.length === 1, "only changed and added ids are reported");
      assert(cleanEdit.contract.items.find((item) => item.id === "item-2").outward === true, "delta validation updates outward for judged items");
      assert(cleanEdit.contract.items.find((item) => item.id === "item-3").outward === false, "added item outward comes from delta validation");

      const unchanged = await desktop.rpc("creation.edit", {
        jobId: started.id,
        items: cleanEdit.contract.items.filter((item) => item.status === "active").map((item) => ({
          id: item.id,
          text: item.text,
          outward: item.outward,
        })),
      });
      assert(unchanged.contract.revision === 2 && unchanged.changedIds.length === 0, "an unchanged edit never calls delta validation");

      const blockedJob = await desktop.rpc("creation.start", { description: "Post a message on my behalf" });
      const blocked = await waitStage(desktop, blockedJob.id, "blocked");
      assert(blocked.result.outcome === "blocked" && blocked.result.missing === "twitch.chat.send", "a blocked request carries its missing capability");
      const cancelled = await desktop.rpc("creation.cancel", { jobId: blockedJob.id });
      assert(cancelled.stage === "cancelled", "a blocked job can be cancelled");
    }
  );
}

export async function caseOverlappingFeedback() {
  const question = "Which messages should count?";
  for (const stale of [
    { outcome: "delta", changes: [{ id: "item-1", text: "Each chat adds ten points.", outward: false }] },
    { outcome: "answer", reply: "Everyone counts." },
  ]) {
    const message = stale.outcome === "delta" ? "Give ten points." : "Does everyone count?";
    await withDesktop({
      interpret: [contractAnswer()],
      delta: [
        // The continuation gives us a model_call event after the UI has read the original review.
        { finishReason: "length", expectPrompt: [message] },
        { ...stale, delayMs: 1500, expectPrompt: [message] },
        { outcome: "clarify", reply: question, expectPrompt: ["Limit who can play."] },
      ],
    }, null, async desktop => {
      const { id: jobId } = await desktop.rpc("creation.start", { description: "Count chats." });
      await waitStage(desktop, jobId, "awaiting_contract");
      await desktop.rpc("ui.start");
      await desktop.rpc("ui.click", { target: "role:button:Workbench" });
      await waitFor(async () => hasElementKey(await desktop.rpc("ui.snapshot"), "creation-approve:" + jobId),
        { label: "original plan before concurrent feedback" });
      await desktop.rpc("ui.click", { target: "key:creation-edit:" + jobId });
      await desktop.rpc("ui.setInput", { key: "creation.feedback." + jobId, value: message });
      await desktop.rpc("ui.click", { target: "key:creation-feedback:" + jobId });
      const events = async () => (await desktop.rpc("creation.events", { jobId })).events;
      await waitFor(async () => (await events()).some(e => e.kind === "model_call" && e.payload.stage === "delta"),
        { label: "Workbench feedback is interpreting the original review" });
      const clarified = await desktop.rpc("creation.feedback", { jobId, message: "Limit who can play." });
      assert(clarified.result.requiresAnswer && clarified.contract.revision === 1, "the newer question keeps the same revision");
      await waitFor(async () => (await events()).filter(e => e.kind === "worker_run" && e.payload.stage === "review").length === 2,
        { label: "both review calls finished" });
      const trace = await events();
      const calls = trace.filter(e => e.kind === "model_call" && e.payload.stage === "delta");
      assert(calls.length === 3 && trace.find(e => e.kind === "contract_clarified")?.seq < calls.at(-1).seq,
        "the question was saved before the slower Workbench reply arrived");
      const saved = await desktop.rpc("creation.get", { jobId });
      assertEqual(saved.result, clarified.result, "a late " + stale.outcome + " cannot answer the newer question");
      assertEqual(saved.contract, clarified.contract, "a late " + stale.outcome + " cannot replace the plan");
      await expectRpcError(desktop.rpc("creation.approve", { jobId }), "invalid_state");
    });
  }
}

async function caseUnknownTrigger() {
  const request = "Announce a goal when someone scores.";
  const voice = "Use text-to-speech";
  const event = { type: "custom", name: "game.goal" };
  const source = "export const scenarios = " + JSON.stringify([{ id: "item-1", steps: [
    {event, expect: [{path:"goals", equals: 1}]},
  ]}]) + ";";
  const action = "Press my Goal button";
  const corrected = "When I press Goal in Studio, say GOAL using text-to-speech.";
  await withDesktop({
    interpret: [
      {outcome:"brainstorm", reply:"How should I announce a goal?", choices:[voice,"Play my recording"]},
      contractAnswer([{text:"When someone scores, say GOAL using text-to-speech.",outward:true}], "Goal Call"),
    ],
    acceptance: [{ source }, {
      outcome: "clarify", reply: "How will I know the home team scored?",
      choices: [
        { label: action, description: "I’ll mark each score myself." },
        { label: "Let chat type !home", description: "Viewers can announce a goal." },
      ],
      expectPrompt: ["the live runtime cannot deliver this custom input", "outcome clarify"],
    }],
    delta: [{outcome:"delta", expectPrompt:[voice,action], expectSystem: ["## Review mode", "## Asking the streamer"],
      excludeSystem: ["## New goof", "## Target-goof mode"], reply:"I’ll add the Goal button.",
      changes:[{id:"item-1",text:corrected,outward:true}], removals:[], additions:[]}],
  }, null, async desktop => {
    const {id:jobId} = await desktop.rpc("creation.start", {description:request});
    await waitStage(desktop, jobId, "brainstorming");
    await desktop.rpc("creation.feedback", {jobId,message:voice});
    await waitStage(desktop, jobId, "awaiting_contract");
    await desktop.rpc("creation.approve", {jobId});
    const waiting = await waitStage(desktop,jobId,["failed","awaiting_contract"]);
    assert(waiting.result.requiresAnswer && !waiting.contract.approvedAt && !waiting.candidateId,
      "an undeliverable event returns to the same conversation before any build");
    await expectRpcError(desktop.rpc("creation.approve",{jobId}),"invalid_state");
    await desktop.rpc("ui.start");
    await desktop.rpc("ui.click", {target:"role:button:Workbench"});
    const recovery = await waitFor(async () => {
      const s = await desktop.rpc("ui.snapshot",{waitMs:80});
      return s.texts.includes(action) && s;
    },{label:"choose a real trigger after a rejected custom event"});
    assert(recovery.texts.includes(voice) && recovery.texts.includes("Goal Call") && recovery.texts.includes("Viewers can announce a goal.") &&
      recovery.texts.filter(t=>t==="Recommended").length===1 && !hasElementKey(recovery,"creation-approve:"+jobId),
      "the trigger question retains the voice decision and shows exactly one recommendation");
    await desktop.rpc("ui.click",{target:"role:radio:"+action});
    await desktop.rpc("ui.click",{target:"role:button:Send answer"});
    const revised=await waitFor(async()=>{
      const job=await desktop.rpc("creation.get",{jobId});
      return job.contract.revision===2 && job;
    },{label:"corrected trigger awaits fresh approval"});
    assert(revised.contract.items[0].text===corrected && !revised.contract.approvedAt &&
      revised.stage==="awaiting_contract" && !revised.candidateId, "a trigger selection cannot approve the replacement plan");
  });
  await withDesktop({
    interpret: [contractAnswer()], acceptance: [{ source }, { source }],
  }, null, async desktop => {
    const { id: jobId } = await desktop.rpc("creation.start", { description: request });
    await waitStage(desktop, jobId, "awaiting_contract");
    await desktop.rpc("creation.approve", { jobId });
    const waiting = await waitStage(desktop, jobId, ["failed", "awaiting_contract"]);
    assert(waiting.result.requiresAnswer && !waiting.result.review.at(-1).choices && !waiting.contract.approvedAt,
      "two invalid triggers leave a written question rather than invented options");
  });
}

async function caseAcceptanceRetryFailure() {
  await withDesktop(
    {
      interpret: [contractAnswer()],
      acceptance: [
        { source: "export const scenarios = [];" },
        { source: "export const scenarios = [" },
      ],
    },
    null,
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      const ready = await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const failed = await waitStage(desktop, started.id, "failed");
      assert(failed.error && failed.error.tag === "acceptance_invalid", "two invalid acceptance answers fail with acceptance_invalid");
      const listed = await desktop.rpc("goofs.list");
      assert(!listed.goofs.some((goof) => goof.id === "chats-raise-the-score"), "an invalid acceptance never installs a goof");
    }
  );
}

async function caseBuildRepairAndDeniedTestWrite() {
  await withDesktop(
    {
      interpret: [contractAnswer()],
      acceptance: [{ source: TWO_CHAT_TEST }],
    },
    [
      {
        tool_calls: [
          { tool: "write_file", path: "logic.test.ts", content: "export const scenarios = [];" },
          { tool: "edit_file", path: "./logic.test.ts", old_string: "equals: 1", new_string: "equals: 0" },
          { tool: "finish", summary: "first attempt", caveats: ["none"] },
        ],
      },
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC },
          { tool: "finish", summary: "fixed the chat loop", caveats: ["kept starter view"] },
        ],
      },
    ],
    async (desktop, profile) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const done = await waitStage(desktop, started.id, "done");
      assert(done.result.summary === "fixed the chat loop", "delivery records the finish summary");
      assertEqual(done.result.caveats, ["kept starter view"], "delivery records finish caveats");
      assert(done.result.verification.ok === true && done.contract.acceptanceDigest, "delivery records the passing verifier and frozen digest");
      const events = await desktop.rpc("creation.events", { jobId: started.id });
      assert(events.events.some((event) => event.kind === "verifier_failed"), "the first attempt failed verification in the same session");
      assert(events.events.some((event) => event.kind === "delivered"), "the build was delivered after the repair");

      const session = await desktop.rpc("agent.session.get", { sessionId: done.result.sessionId });
      assert(session.kind === "build", "the build ran in a build-kind session");
      assert(
        session.messages.filter((message) => message.role === "tool" && message.content.includes("logic.test.ts is locked")).length === 2,
        "full and partial writes to frozen tests are denied"
      );
      assert(
        session.messages.some((message) => message.role === "user" && message.content.includes("deterministic verifier did not accept")),
        "verifier feedback is appended to the same build session"
      );
      assert(session.messages.filter((message) => message.role === "tool" && message.content.includes('"tool":"build.finish"')).length === 2, "one session carried both the first attempt and the repair");

      const goofDir = join(profile, "workspace", "goofs", "chats-raise-the-score");
      const manifest = JSON.parse(readFileSync(join(goofDir, "goof.json"), "utf8"));
      assert(manifest.name === "Score Counter", "the starter goof.json uses the name generated by interpret");
      assertEqual(manifest.description, PROMPT_ITEM, "an omitted card description falls back to approved behaviour");
      assert(readFileSync(join(goofDir, "logic.test.ts"), "utf8") === TWO_CHAT_TEST.trim(), "the frozen acceptance test file was installed unchanged");
      assert(readFileSync(join(goofDir, "logic.ts"), "utf8").includes("for (;;)"), "the repaired logic was installed");
      const validation = await desktop.rpc("goofs.validate", { goofId: "chats-raise-the-score" });
      assert(validation.ok === true, "the delivered goof validates");
    }
  );
}

async function caseReceiptRollback() {
  const profile = tempDir("goofs-e2e-receipt-");
  const desktop = await startDesktop({ profile, env: scoreBuildScripts(profile, 0) });
  const db = new DatabaseSync(join(profile, "goofs.db"));
  try {
    const { id } = await desktop.rpc("creation.start", { description: "chats raise the score" });
    const ready = await waitStage(desktop, id, "awaiting_contract");
    db.exec(`CREATE TRIGGER reject_receipt BEFORE INSERT ON creation_events
      WHEN NEW.kind IN ('contract_approved', 'delivered')
      BEGIN SELECT RAISE(ABORT, 'no test receipt'); END`);
    const approve = () => desktop.rpc("creation.approve", { jobId: id, ifUpdatedAt: ready.updatedAt });
    await expectRpcError(approve(), "storage_error");
    const still = await desktop.rpc("creation.get", { jobId: id });
    assert(still.stage === ready.stage && !still.contract.approvedAt && still.updatedAt === ready.updatedAt,
      "a missing receipt leaves the same unapproved plan open");
    db.exec(`DROP TRIGGER reject_receipt;
      CREATE TRIGGER reject_delivery BEFORE INSERT ON creation_events
      WHEN NEW.kind = 'delivered' BEGIN SELECT RAISE(ABORT, 'no test delivery'); END`);
    await approve();
    const failed = await waitStage(desktop, id, ["done", "failed"]);
    const events = (await desktop.rpc("creation.events", { jobId: id })).events;
    assert(failed.error?.tag === "storage_error" && events.some(e => e.kind === "verification" && e.payload.ok) &&
      events.filter(e => e.kind === "contract_approved").length === 1 && !events.some(e => e.kind === "delivered"),
      "the successful retry cannot commit delivery without its receipt");
    const setting = key => db.prepare("SELECT value FROM settings WHERE key = ?").get(key)?.value;
    assert(!setting("goof.install." + failed.goofId) &&
      JSON.parse(setting("goof.candidate." + failed.result.candidateId)).status !== "accepted" &&
      !db.prepare("SELECT 1 FROM goof_contracts WHERE goof_id = ?").get(failed.goofId) &&
      !existsSync(join(profile, "workspace", "goofs", failed.goofId)),
      "the install, contract, candidate and files roll back together");
    db.exec("DROP TRIGGER reject_delivery");
  } finally { db.close(); await desktop.close({ keepProfile: true }); }
  const restart = await startDesktop({ profile });
  try {
    const { goofs } = await restart.rpc("goofs.list");
    assert(!goofs.some(g => g.id === "chats-raise-the-score"), "restart does not expose a failed install");
  } finally { await restart.close(); }
}

async function caseDraftConflict() {
  const profile = tempDir("goofs-e2e-draft-conflict-");
  const db = new DatabaseSync(join(profile, "goofs.db"));
  try {
    db.exec(readFileSync(new URL("../fixtures/sqlite-migrations/v0.3.6.sql", import.meta.url), "utf8"));
  } finally { db.close(); }
  const dir = join(profile, "workspace", "goofs", "chats-raise-the-score");
  const desktop = await startDesktop({ profile, env: scoreBuildScripts(profile, 1500) });
  try {
    const { id } = await desktop.rpc("creation.start", { description: "chats raise the score" });
    await waitStage(desktop, id, "awaiting_contract");
    await desktop.rpc("creation.approve", { jobId: id });
    await waitStage(desktop, id, "building");
    mkdirSync(dir);
    writeFileSync(join(dir, "logic.ts"), "export const work = 'mine';");
    const conflict = await waitStage(desktop, id, ["done", "failed"]);
    assertEqual(conflict.error?.tag, "tree_changed", "new work at a pending draft's destination wins");
  } finally { await desktop.close({ keepProfile: true }); }
  const restarted = await startDesktop({ profile });
  try {
    assertEqual(readFileSync(join(dir, "logic.ts"), "utf8"), "export const work = 'mine';", "work survives restart");
    assert(!existsSync(join(dir, "goof.json")), "the draft was not partially installed");
    assertEqual((await restarted.rpc("instances.get", { instanceId: "meter" })).goofId, "my-meter", "shipped instance survives");
  } finally { await restarted.close(); }
}

async function caseTwitchAcceptance() {
  const source = `export const scenarios = [
    { id: "item-1", steps: [{ event: { type: "custom", name: "twitch.redemption", payload: { redemptionId: "r1" } },
      expect: [{ path: "score", equals: 1 }] }] }
  ];`;
  const manifest = (test, permissions = []) => ({
    tool: "write_file", path: "goof.json",
    content: JSON.stringify({ goofApi: 1, id: "reward-counter", name: "Reward Counter", version: "0.1.0",
      entry: "logic.ts", state: "state.ts", controls: "controls.ts", view: "view.tsx", panel: "panel.tsx",
      scenarios: [test], integrations: ["twitch"], permissions }),
  });
  const grant = { action: "twitch.events.read", resource: "twitch/events", effect: "allow" };
  const finish = { tool: "finish", summary: "Count rewards", caveats: [] };
  await withDesktop(
    { interpret: [contractAnswer([{ text: "Each Twitch redemption raises the score.", outward: false }], "Reward Counter")],
      acceptance: [{ source }] },
    [
      { tool_calls: [
        { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC },
        { tool: "write_file", path: "other.test.ts", content: source.replace("equals: 1", "equals: 0") },
        manifest("other.test.ts", [grant]), finish,
      ] },
      { tool_calls: [
        { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC.replace('event.type === "chat"', 'event.type === "custom" && event.name === "twitch.redemption"') },
        manifest("logic.test.ts"), finish,
      ] },
      { tool_calls: [manifest("logic.test.ts", [grant]), finish] },
    ],
    async desktop => {
      const { id } = await desktop.rpc("creation.start", { description: "reward counter", platforms: ["twitch"] });
      await waitStage(desktop, id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: id });
      const job = await waitStage(desktop, id, ["done", "failed"], 60000);
      const { events } = await desktop.rpc("creation.events", { jobId: id });
      const rounds = events.filter(e => e.kind === "verification").map(e => e.payload);
      assert(job.stage === "done" && rounds.length === 3 && rounds[2].ok,
        "only the granted, verified redemption delivers: " + JSON.stringify([job.error, rounds]));
      assert(rounds[0].failures.some(f => f.includes("logic.test.ts")), "matching IDs cannot redirect the approved suite");
      assert(rounds[1].failures.some(f => f.includes("twitch.events.read")), "live activity needs a grant");
      const saved = JSON.parse(readFileSync(join(desktop.profile, "workspace/goofs/reward-counter/goof.json"), "utf8"));
      assertEqual(saved.description, "Each Twitch redemption raises the score.", "a builder manifest rewrite keeps the card");
    }
  );
}

async function caseValidationFeedbackAndMetrics() {
  await withDesktop(
    { interpret: [contractAnswer()], acceptance: [{ source: TWO_CHAT_TEST }] },
    [
      {
        expectSystem: ["TwitchBindings", "TtsBindings", "ControlEvent"],
        excludeSystem: ["# Private controls"],
        expectTools: ["read_file", "write_file", "edit_file", "list_files", "delete", "move", "validate_goof", "finish"],
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: MALFORMED_LOGIC },
          { tool: "validate_goof", goof_id: "chats-raise-the-score" },
          { tool: "finish", summary: "first malformed attempt", caveats: [] },
        ],
      },
      {
        tool_calls: [
          ...["", "score", "missing", "active: initialActive()"].map(old_string =>
            ({ tool: "edit_file", path: "logic.ts", old_string, new_string: "active: false" })),
          { tool: "edit_file", file_path: "logic.ts", old_string: "function initialActive(): boolean {\n  return false;\n}\n", new_string: "" },
          { tool: "validate_goof", goof_id: "chats-raise-the-score" },
          { tool: "finish", summary: "fixed static initialState", caveats: [] },
        ],
      },
    ],
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const done = await waitStage(desktop, started.id, "done");
      const trace = await desktop.rpc("creation.trace", { jobId: started.id });
      const events = trace.events;
      const suite = join(desktop.profile, "benchmark.json");
      writeFileSync(suite, JSON.stringify([{
        id: "scripted-repair", prompt: "chats raise the score", jobId: started.id,
        checks: [{ expect: "Each chat message adds one point", pass: null }],
      }]));
      const { report } = await runCreation(["suite", suite], { profile: desktop.profile });
      assert(report.completed === 1 && report.runs[0].failedVerifications === 1, "suite records repaired builds");
      assert(report.unreviewedCompleted === 1 && report.behaviorPassed === 0, "building alone cannot pass a behavior check");
      const failedVerification = events.filter((event) => event.kind === "verification" && !event.payload.ok);
      assert(failedVerification.length === 1, "the malformed initialState fails one verifier round");
      assert(
        failedVerification[0].payload.failures.some((failure) => failure.includes("initial_state_not_static") && failure.includes("initialState.active") && failure.includes("function call")),
        "the verifier error names the bad initialState path and call"
      );
      assert(events.some((event) => event.kind === "verification" && event.payload.ok), "the repaired build passes verification");
      const modelCalls = events.filter((event) => event.kind === "model_call");
      assert(modelCalls.some((event) => event.payload.stage === "interpret" && event.payload.inputTokens > 0 && event.payload.outputTokens > 0), "creation events record interpret model tokens");
      assert(modelCalls.some((event) => event.payload.stage === "acceptance" && event.payload.inputTokens > 0 && event.payload.outputTokens > 0), "creation events record acceptance model tokens");
      assert(modelCalls.every((event) => typeof event.payload.durationMs === "number" && event.payload.model), "creation model calls record model and duration");
      const buildCalls = trace.agentSteps.filter((step) => step.kind === "model_call");
      assert(buildCalls.length >= 2 && buildCalls.every((step) => typeof step.payload.durationMs === "number" && typeof step.payload.outputTokens === "number"), "agent steps record build model calls per step");
      const toolSteps = trace.agentSteps.filter((step) => step.kind === "tool_call");
      const edits = toolSteps.filter(step => step.payload.editDigest);
      assertEqual(edits.map(step => step.payload.tag), ["edit_mismatch", "edit_mismatch", "edit_mismatch", null, null],
        "only a unique match changes the file; deletion uses the same workspace write receipts");
      const validateStep = toolSteps.find((step) => step.payload.tool === "goof.validate");
      assert(
        validateStep && validateStep.payload.errors.some((error) => error.includes("initial_state_not_static") && error.includes("initialState.active")) && validateStep.payload.resultBytes < 5000,
        "the build trace records a compact validate_goof result with the error"
      );
      const checks = toolSteps.filter(step => ["goof.validate", "goof.test"].includes(step.payload.tool));
      assertEqual(checks.map(step => step.payload.tool), ["goof.validate", "goof.validate"], "one scoped check for each edit");
      assert(checks.every(step => Number.isFinite(step.payload.durationMs)), "each check records elapsed time");
      assert(trace.agentBudget && trace.agentBudget.steps > 0 && trace.creationMeter && trace.creationMeter.calls >= 2, "the trace exposes agent and creation budgets");
      const session = await desktop.rpc("agent.session.get", { sessionId: done.result.sessionId });
      const validateMessages = session.messages.filter((message) => message.role === "tool" && message.content.includes('"tool":"goof.validate"'));
      assert(
        validateMessages.length >= 1 && validateMessages[0].content.includes("initial_state_not_static") && validateMessages[0].content.includes("initialState.active") && validateMessages[0].content.length < 5000,
        "the builder sees the compact initialState error in its tool result"
      );
      const repaired = JSON.parse(validateMessages.at(-1).content).value;
      assert(repaired.ok && repaired.checks.errors.length === 0 && repaired.testHost === "ok" &&
        repaired.tests.some(test => test.id === "item-1" && test.status === "passed") &&
        repaired.preview.status === "captured" && repaired.preview.ok && Array.isArray(repaired.preview.states),
        "one report covers diagnostics, approved scenarios and preview status");
      assert(!validateMessages.some((message) => message.content.includes("data:image")), "validation tool results carry no embedded preview images");
    }
  );
}

export async function caseStalledCheck() {
  const write = content => ({ tool: "write_file", path: "logic.ts", content });
  const validate = { tool: "validate_goof", goof_id: "chats-raise-the-score" };
  const again = { tool_calls: [validate] };
  const failed = { tool_calls: [write(MALFORMED_LOGIC), validate] };
  await withDesktop(
    { interpret: Array.from({ length: 3 }, () => contractAnswer()), acceptance: Array(3).fill(TWO_CHAT_TEST) },
    [
      failed, failed, again,
      failed, again, { tool_calls: [validate, { tool: "finish", summary: "Still broken" }] },
      { tool_calls: [write(MALFORMED_LOGIC.replace("return false;", 'return "wrong";')), validate] },
      again,
      { tool_calls: [write(FIXED_LOGIC), validate, { tool: "finish", summary: "Fixed the score" }] },
    ],
    async desktop => {
      async function attempt() {
        const {id} = await desktop.rpc("creation.start", { description: "chats raise the score" });
        await waitStage(desktop, id, "awaiting_contract");
        await desktop.rpc("creation.approve", { jobId: id });
        const job = await waitStage(desktop, id, ["done", "failed"]);
        const trace = await desktop.rpc("creation.trace", { jobId: id });
        const checks = trace.agentSteps.filter(step => step.payload.tool === "goof.validate").map(step => step.payload);
        return { job, checks, events: trace.events };
      }
      const stalled = await attempt();
      assert(stalled.job.error?.tag === "stuck" && stalled.job.result.candidateId,
        "an unchanged failed check stops inside the builder with the draft preserved: " + JSON.stringify([stalled.job.error,stalled.checks.map(s=>[s.status,s.reused,s.validateOk,s.typecheckOk,s.lintOk,s.errors[0]?.slice(0,95)])]));
      assertEqual(stalled.checks.map(step => step.reused), [null, 1, 2], "a no-op rewrite cannot force another full check");
      assert(!stalled.events.some(e => ["delivered", "verification"].includes(e.kind)), "no false submission of a stalled draft");
      const submitted = await attempt();
      assert(submitted.job.error?.tag === "stuck" && submitted.checks[2]?.reused === 2 &&
        !submitted.events.some(e => ["delivered", "verification"].includes(e.kind)),
        "a finish in the stalled batch cannot submit unchanged broken files");
      const fixed = await attempt();
      const session = await desktop.rpc("agent.session.get", { sessionId: fixed.job.result.sessionId });
      const report = session.messages.find(m => m.role === "tool" && m.content.includes('"tool":"goof.validate"'));
      const errors = JSON.parse(report.content).value.checks.typecheck.diagnostics;
      assert(errors.some(e => e.path === "logic.ts" && e.line > 0) && !report.content.includes(desktop.profile),
        "builder diagnostics point to a workspace file and line: " + JSON.stringify(errors));
      assert(fixed.job.stage === "done" && fixed.checks[1].reused === 1 && !fixed.checks[2].reused &&
        fixed.events.filter(e => e.kind === "verification" && e.payload.ok).length === 1,
        "changed files get a fresh check and a separate delivery verifier: " + JSON.stringify(fixed.job.error));
    }
  );
}

async function caseIncompleteBuild() {
  await withDesktop(
    { interpret: [contractAnswer()], acceptance: [TWO_CHAT_TEST] },
    Array.from({ length: 3 }, () => ({ message: "I am done" })),
    async (desktop) => {
      const job = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, job.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: job.id });
      const failed = await waitStage(desktop, job.id, "failed");
      assertEqual(failed.error?.tag, "incomplete_build", "text-only stops do not masquerade as verifier failures");
      const { events } = await desktop.rpc("creation.events", { jobId: job.id });
      assert(!events.some(event => event.kind === "verification"), "the untouched starter never goes to verification");
    }
  );
}

// The simulator can deliver a control that no real panel declares. Generic checks alone would accept it.
export const failedScripts = {
  creation: {
    interpret: [contractAnswer()],
    acceptance: [{ source: `export const scenarios = [
      { id: "item-1", steps: [{ event: { type: "control", id: "missing_control", value: true },
        expect: [{ path: "score", equals: 1 }] }] }
    ];` }],
  },
  agent: [
    { tool_calls: [
      { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC.replace('event.type === "chat"', 'event.type === "control"') },
      { tool: "finish", summary: "handled the control", caveats: [] },
    ] },
    { tool_calls: [{ tool: "finish", summary: "still no change", caveats: [] }] },
  ],
};

async function installedVersions(desktop) {
  const listed = await desktop.rpc("goofs.list");
  return Object.fromEntries(listed.goofs.map((goof) => [goof.id, goof.version]));
}

export async function checkFailedBuild(desktop) {
  const versionsBefore = await installedVersions(desktop);
  const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
  await waitStage(desktop, started.id, "awaiting_contract");
  await desktop.rpc("creation.approve", { jobId: started.id });
  const failed = await waitStage(desktop, started.id, "failed");
  assert(failed.error && failed.error.tag === "stuck", "the same verifier signature twice ends stuck");
  const stuckId = failed.result.candidateId;
  assert(stuckId, "the stuck job reports its candidate");
  const db = new DatabaseSync(join(desktop.profile, "goofs.db"), { readOnly: true });
  let candidate;
  try {
    candidate = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = ?").get("goof.candidate." + stuckId).value);
  } finally { db.close(); }
  assert(candidate.status === "ready", "the failed Studio build passed the generic checks");
  const { goofId } = candidate;
  const listed = await desktop.rpc("goofs.candidates", { goofId });
  assert(!listed.some((candidate) => candidate.id === stuckId), "a stuck creation candidate is hidden from manual review");
  const direct = await desktop
    .rpc("goofs.accept", { candidateId: stuckId, skipPreview: true })
    .then(() => null, (error) => error);
  assert(direct && direct.code === "creation_managed", "a creation candidate cannot be accepted outside Studio");
  const events = await desktop.rpc("creation.events", { jobId: started.id });
  assertEqual(events.events.filter((event) => event.kind === "verifier_failed").length, 1, "the stuck build only sent one verifier retry");
  const rounds = events.events.filter(e => e.kind === "verification");
  assert(rounds.length === 2 && rounds.every(e => e.payload.checksOk && e.payload.failures.some(f => f.startsWith("runtime parity:"))),
    "both rounds fail live parity despite passing generic checks");
  assertEqual(await installedVersions(desktop), versionsBefore, "a failed build leaves the installed version unchanged");
  return failed;
}

async function caseStuck() {
  await withDesktop(failedScripts.creation, failedScripts.agent, async (desktop) => {
    const failed = await checkFailedBuild(desktop);
    assert(failed.goofId, "a failed build can have an ID without an installation");
    await desktop.rpc("ui.start");
    await desktop.rpc("ui.click", { target: "role:button:Workbench" });
    const view = await waitFor(async () => {
      const s = await desktop.rpc("ui.snapshot", { waitMs: 100 });
      return s.texts.includes("That did not finish") ? s : null;
    }, { label: "failed build in Workbench" });
    assert(!view.elements.some(e => e.role === "button" && e.name === "Open goof"),
      "a failed creation cannot open an uninstalled goof");
    const retry = await desktop.rpc("ui.click", { target: "role:button:Edit request and retry" });
    assert(retry.screen === "Dashboard" && retry.elements.some(e => e.key === "dashboard-build" && !e.disabled) &&
      retry.creation.length === view.creation.length && retry.creation.some(row => row.id === failed.id && row.stage === "failed"),
      "retry reopens the request on Home for an explicit send without starting another job");
  });
}

async function caseBudgetStop() {
  const agent = [];
  for (let index = 0; index < 39; index += 1) {
    agent.push({ tool_calls: [{ tool: "list_files", path: "." }] });
  }
  await withDesktop(
    { interpret: [contractAnswer()], acceptance: [{ source: TWO_CHAT_TEST }] },
    [...agent.slice(0, 24), { tool_calls: [
      { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC },
      { tool: "finish", summary: "finished after 24 steps", caveats: [] },
    ] }],
    async (desktop) => {
      const job = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, job.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: job.id });
      await waitStage(desktop, job.id, "done", 45000);
    }
  );
  agent.push({ message: "budget summary" });
  await withDesktop(
    { interpret: [contractAnswer()], acceptance: [{ source: TWO_CHAT_TEST }] },
    agent,
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const failed = await waitStage(desktop, started.id, "failed", 45000);
      const trace = await desktop.rpc("creation.trace", { jobId: started.id });
      const calls = trace.agentSteps.filter(step => step.kind === "model_call");
      assert(calls.length === 40 && calls[38].payload.toolsEnabled && !calls[39].payload.toolsEnabled, "only the final turn is summary-only");
      assert(failed.error && failed.error.tag === "budget_exhausted", "budget exhaustion fails with budget_exhausted");
    }
  );
}

async function caseCancel() {
  await withDesktop(
    { interpret: [contractAnswer()], acceptance: [{ source: TWO_CHAT_TEST }] },
    [{ delayMs: 1500, tool_calls: [{ tool: "finish", summary: "too late", caveats: [] }] }],
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      await waitStage(desktop, started.id, "building");
      const cancelled = await desktop.rpc("creation.cancel", { jobId: started.id });
      assert(cancelled.stage === "cancelled", "a building job can be cancelled");
      await new Promise((resolve) => setTimeout(resolve, 1800));
      const after = await desktop.rpc("creation.get", { jobId: started.id });
      assert(after.stage === "cancelled", "the build worker never overrides a cancelled job");
      const events = await desktop.rpc("creation.events", { jobId: started.id });
      assert(!events.events.some((event) => event.kind === "delivered"), "a cancelled build is never delivered");
    }
  );
}

async function caseRestartAwaitingAndInterrupted() {
  const profile = tempDir("goofs-e2e-creation-restart-");
  const pitch = { outcome: "brainstorm", reply: "A shared chat counter or a guessing game?" };
  let desktop = await startDesktop({ profile, env: writeScripts(profile, { interpret: [contractAnswer(), contractAnswer(), pitch] }, null) });
  let waiting;
  try {
    const started = await desktop.rpc("creation.start", { description: "waiting contract" });
    waiting = await waitStage(desktop, started.id, "awaiting_contract");
    const older = await desktop.rpc("creation.start", { description: "an earlier approval with an explanation" });
    const earlier = await waitStage(desktop, older.id, "awaiting_contract");
    const idea = await desktop.rpc("creation.start", { description: "something for chat" });
    await waitStage(desktop, idea.id, "brainstorming");
    await desktop.close({ keepProfile: true });

    const delayed = { delayMs: 8000, ...contractAnswer() };
    desktop = await startDesktop({ profile, env: writeScripts(profile, { interpret: [delayed] }, null) });
    const restored = await desktop.rpc("creation.get", { jobId: waiting.id });
    assert(restored.stage === "awaiting_contract" && restored.contract.revision === waiting.contract.revision, "awaiting_contract survives a restart untouched");
    const saved = await desktop.rpc("creation.get", { jobId: idea.id });
    assert(saved.stage === "brainstorming" && saved.result.review.at(-1).text === pitch.reply, "ideas survive restart");
    const message = "the first one, add one per message";
    const active = await desktop.rpc("creation.feedback", { jobId: idea.id, message });
    assert(active.stage === "interpreting", "the delayed job starts interpreting");
    await waitFor(async () => {
      const { events } = await desktop.rpc("creation.events", { jobId: active.id });
      return events.filter(e => e.kind === "worker_started" && e.payload.stage === "interpret").length === 2;
    }, { timeout: 5000, interval: 50, label: "second interpretation worker starts before interruption" });
    await desktop.close({ keepProfile: true });

    const question = "Should the score stay private?";
    const db = new DatabaseSync(join(profile, "goofs.db"));
    try {
      // Older reviews saved the question and its choices without a requiresAnswer flag.
      const review = [
        { role: "user", text: "Keep it off stream." },
        { role: "assistant", text: question, choices: ["Keep it private", "Show it on stream"] },
      ];
      db.prepare("UPDATE creation_jobs SET result_json = ? WHERE id = ?")
        .run(JSON.stringify({ outcome: "clarify", review }), waiting.id);
      db.prepare("UPDATE creation_jobs SET result_json = ? WHERE id = ?")
        .run(JSON.stringify({ outcome: "clarify", review: [
          { role: "user", text: "Is there one shared score?" },
          { role: "assistant", text: "Yes, everyone contributes to the same score." },
        ] }), earlier.id);
    } finally { db.close(); }
    const answer = { ...contractAnswer(), expectPrompt: [pitch.reply, message] };
    const delta = [{ outcome: "answer", reply: "The score is already private.", expectPrompt: [question, "Keep it private"] }];
    desktop = await startDesktop({ profile, env: writeScripts(profile, { interpret: [answer], delta }, null) });
    const interrupted = await desktop.rpc("creation.get", { jobId: active.id });
    assert(interrupted.stage === "interrupted", "an active job becomes interrupted after a restart");
    const resumed = await desktop.rpc("creation.resume", { jobId: active.id });
    assert(resumed.stage === "interpreting", "resuming an interrupted interpreting job re-enters interpreting");
    const finished = await waitStage(desktop, active.id, "awaiting_contract");
    assert(finished.contract.items.length === 1, "the resumed interpret worker reaches a contract");
    const events = await desktop.rpc("creation.events", { jobId: active.id });
    assert(events.events.some((event) => event.kind === "interrupted") && events.events.some((event) => event.kind === "resumed") && events.events.some((event) => event.kind === "contract_ready"), "the event log records interrupt, resume and contract");
    await desktop.rpc("creation.cancel", { jobId: active.id });
    const { report } = await runCreation(["benchmark", active.id], { profile });
    assert(report.current.stage === "cancelled" && report.current.processingMs === null,
      "a completed resume cannot hide time lost in the interrupted worker");

    await expectRpcError(desktop.rpc("creation.approve", { jobId: waiting.id }), "invalid_state");
    await desktop.rpc("ui.start");
    const click = target => desktop.rpc("ui.click", { target });
    await click("role:button:Workbench");
    await waitFor(async () => {
      const current = await desktop.rpc("ui.snapshot", { waitMs: 80 });
      return hasElementKey(current, "workbench-recent") && current.creation.some(row => row.id === waiting.id);
    }, { label: "restored drafts are available in Recent work" });
    await click("key:workbench-recent");
    const legacy = await click("key:workbench-job:" + waiting.id);
    const approve = "creation-approve:" + waiting.id;
    assert(legacy.texts.includes(question) && legacy.texts.includes("Waiting for your answer") &&
      !hasElementKey(legacy, approve) && !hasElementKey(legacy, "keep-plan:" + waiting.id),
      "an older clarification with choices still requires an answer when reopened");
    const selected = await click("role:radio:Keep it private");
    assert(selected.texts.includes("Your answer: Keep it private") && !hasElementKey(selected, approve),
      "picking the legacy reply leaves the plan locked");
    await click("key:workbench-recent");
    const cancelled = await click("key:workbench-job:" + active.id);
    assert(cancelled.texts.includes("Cancelled") && !cancelled.texts.includes("Your answer: Keep it private"),
      "the answer stays with the draft when opening another job");
    await click("key:workbench-recent");
    const returned = await click("key:workbench-job:" + waiting.id);
    assert(returned.texts.includes("Your answer: Keep it private") && !hasElementKey(returned, approve),
      "returning to the draft restores the pending answer and its approval guard");
    await click("key:creation-feedback:" + waiting.id);
    await waitFor(async () => {
      const current = await desktop.rpc("ui.snapshot", { waitMs: 80 });
      return current.texts.includes("The score is already private.") && hasElementKey(current, approve);
    }, { label: "explicitly answering the earlier question restores approval" });
    const replied = await desktop.rpc("creation.get", { jobId: waiting.id });
    assert(replied.result.requiresAnswer === false && replied.result.review.at(-2).text === "Keep it private" &&
      replied.stage === "awaiting_contract" && !replied.contract.approvedAt && replied.contract.revision === waiting.contract.revision,
      "the answer is saved without changing or approving the existing plan");
    await click("key:workbench-recent");
    const explanation = await click("key:workbench-job:" + earlier.id);
    assert(hasElementKey(explanation, "keep-plan:" + earlier.id) && !hasElementKey(explanation, "creation-approve:" + earlier.id),
      "an older reply without choices can be kept explicitly, not approved by accident");
    await click("key:keep-plan:" + earlier.id);
    await waitFor(async () => hasElementKey(await desktop.rpc("ui.snapshot", { waitMs: 100 }), "creation-approve:" + earlier.id),
      { label: "keeping the unmodified plan requires no new model reply" });
    const kept = await desktop.rpc("creation.get", { jobId: earlier.id });
    assert(kept.stage === "awaiting_contract" && kept.result.review.length === 2 && kept.result.requiresAnswer === false &&
      !kept.contract.approvedAt && kept.contract.revision === earlier.contract.revision,
      "keeping a plan preserves its conversation and does not approve or start a build");
  } finally {
    if (desktop) await desktop.close();
  }
}


async function caseTargetRevision() {
  const profile = tempDir("goofs-e2e-creation-revision-");
  const baseEnv = writeScripts(
    profile,
    {
      interpret: [
        contractAnswer([
          { text: PROMPT_ITEM, outward: false },
          { text: "The goof marks itself active after a chat.", outward: false },
          { text: "A first chat raises the score to one.", outward: false },
        ]),
      ],
      acceptance: [{ source: BASE_REVISION_TEST }],
    },
    [
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: REVISION_BASE_LOGIC },
          { tool: "finish", summary: "initial build", caveats: [] },
        ],
      },
    ]
  );
  let desktop = await startDesktop({ profile, env: baseEnv });
  let goofId;
  let baseTestDigest;
  try {
    const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
    await waitStage(desktop, started.id, "awaiting_contract");
    await desktop.rpc("creation.approve", { jobId: started.id });
    const done = await waitStage(desktop, started.id, "done");
    goofId = done.result.goofId;
    assert(goofId && done.contract.revision === 1, "the initial build stores a revision-1 contract");
    baseTestDigest = done.contract.acceptanceDigest;
    const installed = readFileSync(join(profile, "workspace", "goofs", goofId, "logic.test.ts"), "utf8").trim();
    assert(installed === BASE_REVISION_TEST.trim(), "the initial acceptance file is installed");
    await desktop.close({ keepProfile: true });
    desktop = null;
  } finally {
    if (desktop) await desktop.close();
  }

  const revisionEnv = writeScripts(
    profile,
    {
      interpret: [
        {
          outcome: "delta",
          changes: [
            {
              id: "item-2",
              text: "The goof sets its label to alive after a hello chat.",
              outward: false,
            },
          ],
          removals: ["item-3"],
          additions: [
            {
              text: "When a chat message says reset, the goof sets its score to zero.",
              outward: false,
            },
          ],
        },
        { outcome: "answer", reply: "Each chat adds one to the score; reset clears it." },
      ],
      acceptance: [{ source: REVISION_PROPOSED }],
    },
    [
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: REVISION_LOGIC },
          { tool: "write_file", path: "logic.test.ts", content: REVISION_TAMPERED_TEST },
          { tool: "finish", summary: "first revision attempt", caveats: [] },
        ],
      },
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: REVISION_LOGIC },
          { tool: "write_file", path: "logic.test.ts", content: REVISION_ALLOWED_TEST },
          { tool: "finish", summary: "revised hello and reset", caveats: ["adjusted a changed scenario"] },
        ],
      },
    ]
  );
  desktop = await startDesktop({ profile, env: revisionEnv });
  try {
    const started = await desktop.rpc("creation.revise", {
      goofId,
      message: "Make hello say alive, add reset, and drop the first chat rule.",
    });
    assert(started.mode === "revise" && started.goofId === goofId, "a revision job targets the goof");
    const ready = await waitStage(desktop, started.id, "awaiting_contract");
    assert(ready.contract.revision === 2, "the revision delta bumps the contract revision");
    assertEqual(
      ready.contract.items.filter((item) => item.status === "active").map((item) => item.id),
      ["item-1", "item-2", "item-4"],
      "the delta changes, removes and adds only the named items"
    );
    assertEqual(ready.result.changedIds, ["item-2"], "the delta reports changed ids");
    assertEqual(ready.result.removedIds, ["item-3"], "the delta reports removed ids");
    assertEqual(ready.result.addedIds, ["item-4"], "the delta reports added ids");

    await expectRpcError(
      desktop.rpc("creation.revise", { goofId, message: "Start a second change too." }),
      "conflict"
    );

    await desktop.rpc("creation.approve", { jobId: started.id });
    const done = await waitStage(desktop, started.id, "done");
    assert(done.contract.revision === 2, "delivery persists the new contract revision");
    assert(done.result.version, "delivery records the accepted version");
    assertEqual(
      done.result.revisionDelta,
      {
        unchangedIds: ["item-1"],
        changedIds: ["item-2"],
        addedIds: ["item-4"],
        removedIds: ["item-3"],
      },
      "the revision delta records the scenario plan"
    );
    const events = await desktop.rpc("creation.events", { jobId: started.id });
    assert(
      events.events.some(
        (event) =>
          event.kind === "verifier_failed" &&
          JSON.stringify(event.payload.failures).includes("unchanged scenario item-1 was modified")
      ),
      "the verifier rejects edits to an unchanged scenario"
    );
    assert(
      events.events.some((event) => event.kind === "delivered"),
      "the revision delivers after the same-session repair"
    );

    const session = await desktop.rpc("agent.session.get", { sessionId: done.result.sessionId });
    assert(
      session.messages.some(
        (message) =>
          message.role === "user" &&
          message.content.includes("deterministic verifier did not accept")
      ),
      "the revision build repairs inside one session"
    );
    const installedTest = readFileSync(join(profile, "workspace", "goofs", goofId, "logic.test.ts"), "utf8");
    assert(installedTest.includes('id: "item-1"') && installedTest.includes('expect: [{ path: "score", equals: 1 }]'), "the unchanged scenario body is preserved");
    assert(installedTest.includes('path: "active", equals: true'), "the changed scenario body may be edited during revision");
    assert(!installedTest.includes('id: "item-3"'), "the removed scenario is dropped from the acceptance file");
    assert(done.contract.acceptanceDigest !== baseTestDigest, "the delivered contract stores the new acceptance digest");

    const validation = await desktop.rpc("goofs.validate", { goofId });
    assert(validation.ok === true, "the revised goof validates");

    const currentTree = async () => (await desktop.rpc("goofs.list")).goofs.find(g => g.id === goofId).treeSha256;
    const beforeAnswer = await currentTree();
    assert(beforeAnswer, "the delivered revision has an installed tree");
    await desktop.rpc("ui.start");
    await desktop.rpc("ui.resize", { width: 1280, height: 800 });
    const click = target => desktop.rpc("ui.click", { target });
    const history = (label, check) => waitFor(async () => {
      const s = await desktop.rpc("ui.snapshot", { waitMs: 100 });
      return check(s.texts) ? s : null;
    }, { label, timeout: 10000 });
    await click("role:button:Workbench");
    await history("delivered revision in History", texts =>
      texts.includes("Your goof is ready") && texts.some(t => t.endsWith("in rehearsal chat.") || t === "Try it privately in Rehearse."));
    await click("role:button:Open goof");
    await history("open delivered goof", texts => texts.includes("Configure") || texts.includes("Skip for now"));
    await click("key:studio-options");
    await history("Studio options", texts => texts.includes("Ask for a change"));
    await click("role:button:Ask for a change");
    await history("revision thread", texts => texts.includes("The new version is ready"));

    const dir = join(profile, "workspace", "goofs", goofId);
    const logic = join(dir, "logic.ts");
    const original = readFileSync(logic, "utf8");
    try {
      writeFileSync(logic, original + "\n// Local edit\n");
      const another = await desktop.rpc("creation.create", { description: "An unrelated draft" });
      const stale = await history("modified installation in revision thread", texts =>
        texts.some(t => t.startsWith("The installed files have changed.")));
      assert(!stale.texts.includes("The new version is ready") && !stale.texts.some(t => t.startsWith("Restart the goof")),
        "a stale revision gives no ready or restart advice");
      const aside = join(profile, "saved-goof");
      renameSync(dir, aside);
      try {
        await desktop.rpc("creation.cancel", { jobId: another.id });
        const missing = await history("uninstalled revision in Workbench", texts =>
          texts.includes("Earlier delivery") && texts.some(t => t.startsWith("This goof is no longer installed.")));
        assert(missing.texts.includes(started.description) && !missing.texts.includes("An unrelated draft") &&
          !missing.texts.includes("The new version is ready") && !missing.texts.includes("Open current goof"),
          "the removed goof's thread stays on its own delivery even with newer jobs");
      } finally { renameSync(aside, dir); }
    } finally { writeFileSync(logic, original); }

    const question = await desktop.rpc("creation.revise", {
      goofId,
      message: "How does the score work?",
    });
    const answered = await waitStage(desktop, question.id, "answered");
    assert(answered.result.outcome === "answer" && answered.result.reply.includes("score"), "an answer-only revision returns the answer");
    assert(answered.result.version === undefined && answered.contract.revision === 2, "an answer-only revision creates no version");
    assertEqual(await currentTree(), beforeAnswer, "a question leaves the installed tree unchanged");
    await history("answer in thread", texts => texts.includes(answered.result.reply));
    await click("role:button:History");
    for (const [language, label, title] of [
      ["en", "Answered — nothing changed", "Question"],
      ["ru", "Ответ получен — ничего не изменилось", "Вопрос"],
    ]) {
      if (language === "ru") await desktop.rpc("settings.set", { key: "ui.language", value: language });
      const view = await history("answer in History: " + language, texts =>
        texts.includes(label) && texts.includes(answered.result.reply) && texts.includes(title));
      assert(view.texts.includes(language === "ru" ? "Недавние задачи" : "Recent work") &&
        !view.texts.some(t => /^(AGENT SESSIONS|СЕАНСЫ АГЕНТА|TRANSCRIPT|СТЕНОГРАММА)$/.test(t)) &&
        !view.elements.some(e => /^(Open session:|Открыть сеанс:)/.test(e.name)),
        "history shows recent work without agent sessions: " + language);
      assert(view.elements.some(e => e.role === "button" && e.name === (language === "ru" ? "Открыть гуф" : "Open goof")),
        "an answer keeps the previous version reachable: " + language);
      assert(!view.texts.some(t => /^(Installed\.|Установлено\.|Your goof is ready|Ваш гуф готов)/.test(t)),
        "answer-only history never announces an installation: " + language);
      const picker = await click("key:workbench-recent");
      assert([done.id, question.id].every(id => hasElementKey(picker, "workbench-job:" + id)),
        "Recent work lists both the installed revision and the answer: " + language);
      await click("key:workbench-job:" + question.id);
      await history("reopened answer: " + language, texts => texts.includes(label) && texts.includes(answered.result.reply));
    }
  } finally {
    if (desktop) await desktop.close();
  }
}

async function caseRevisionControlAlignment() {
  const tests = (id, label) => `export const scenarios = [
    { id: "item-1", description: "Keep setGamePhrase as text", steps: [
      { event: { type: "control", id: "${id}", value: "go" }, expect: [{ path: "label", equals: "go" }] }
    ] },
    { id: "item-2", description: "A chat updates the label", steps: [
      { event: { type: "chat", message: { id: "m", author: "alice", body: "hello" } }, expect: [{ path: "label", equals: "${label}" }] }
    ] }
  ];`;
  const logic = (chat) => `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";
export default defineGoof<State>({
  name: "phrase-keeper", initialState: { score: 0, label: "idle", active: false },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "control" && event.id === "set_game_phrase" && typeof event.value === "string") {
        await ctx.setState({ label: event.value });
      } else if (event.type === "chat") {
        await ctx.setState({ label: ${chat} });
      }
    }
  }
});`;
  const controls = 'export const controls = [{ id: "set_game_phrase", label: "Game phrase", kind: "text", default: "" }];';
  const finish = { tool: "finish", summary: "updated the label", caveats: [] };
  const legacy = tests("setGamePhrase", "received");
  await withDesktop({
    interpret: [
      { ...contractAnswer([{ text: "Setting the game phrase updates the label.", outward: false },
        { text: "Chat sets the label to received.", outward: false }]), viewerOverlay: false },
      { outcome: "delta", changes: [{ id: "item-2", text: "Chat sets the label to the message.", outward: false }], additions: [], removals: [] },
    ],
    acceptance: [{ source: tests("set_game_phrase", "received") },
      { expectPrompt: ["set_game_phrase"], source: tests("setGamePhrase", "hello") }],
  }, [
    { tool_calls: [{ tool: "write_file", path: "controls.ts", content: controls },
      { tool: "write_file", path: "logic.ts", content: logic('"received"') }, finish] },
    { tool_calls: [{ tool: "write_file", path: "logic.ts", content: logic("event.message.body") }, finish] },
  ], async (desktop, profile) => {
    const approve = async ({ id }) => {
      await waitStage(desktop, id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: id });
      const job = await waitStage(desktop, id, ["done", "failed"]);
      assert(job.stage === "done", "control build failed: " + JSON.stringify(job.error));
      return job;
    };
    const first = await approve(await desktop.rpc("creation.start", { description: "Keep the game phrase" }));
    const { goofId } = first.result;
    const dir = join(profile, "workspace", "goofs", goofId);
    // Seed a pre-parity contract in the disposable profile; only its tests used camelCase.
    const db = new DatabaseSync(join(profile, "goofs.db"));
    try {
      const hash = sha256Hex(legacy);
      db.prepare(`UPDATE goof_contracts SET contract_json = json_set(contract_json, '$.acceptanceSource', ?, '$.acceptanceDigest', ?),
        acceptance_source = ?, acceptance_digest = ? WHERE goof_id = ?`).run(legacy, hash, legacy, hash, goofId);
    } finally { db.close(); }
    writeFileSync(join(dir, "logic.test.ts"), legacy);
    const done = await approve(await desktop.rpc("creation.revise", { goofId, message: "Show the latest chat message instead." }));
    const installed = readFileSync(join(dir, "logic.test.ts"), "utf8");
    assert(installed.includes('"set_game_phrase"') && !installed.includes('"setGamePhrase"') && installed.includes("Keep setGamePhrase as text"),
      "only the inherited event ID is repaired, not strings containing its old spelling");
    assertEqual(done.contract.acceptanceDigest, sha256Hex(installed), "the repaired source is frozen before the build");
    assertEqual(readFileSync(join(dir, "controls.ts"), "utf8").trim(), controls, "the live controls stay unchanged");
    const { events } = await desktop.rpc("creation.events", { jobId: done.id });
    assert(events.some(e => e.kind === "acceptance_controls_aligned" && e.payload.events === 1) &&
      !events.some(e => e.kind === "acceptance_rejected" || e.kind === "verifier_failed"), "the host repairs inheritance without a model retry");
  });
}

async function caseModelRetryAndLength() {
  await withDesktop(
    {
      interpret: [contractAnswer()],
      acceptance: [
        { error: { tag: "vendor_error", message: "temporary outage", retryable: true } },
        { text: '{"source":"cut off', finishReason: "length" },
        { source: TWO_CHAT_TEST },
      ],
    },
    [
      { error: { tag: "vendor_error", message: "temporary outage", retryable: true } },
      { finishReason: "length", message: "still reasoning" },
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC },
          { tool: "finish", summary: "done after retry", caveats: [] },
        ],
      },
    ],
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const done = await waitStage(desktop, started.id, "done");
      assert(done.result.summary === "done after retry", "the build completes after retry and length continuation");
      const session = await desktop.rpc("agent.session.get", { sessionId: done.result.sessionId });
      assert(
        session.messages.some((message) => message.role === "assistant" && message.content === "still reasoning"),
        "a length-stopped reply is kept and continued in the same session"
      );
    }
  );
}

async function caseNonRetryableFailure() {
  await withDesktop(
    {
      interpret: [contractAnswer()],
      acceptance: [
        { error: { tag: "unauthorized", message: "bad key", retryable: false } },
        { source: TWO_CHAT_TEST },
      ],
    },
    null,
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const failed = await waitStage(desktop, started.id, "failed");
      assert(failed.error && failed.error.tag === "unauthorized", "a non-retryable model failure is not retried");
    }
  );
  await withDesktop(
    { interpret: [contractAnswer()], acceptance: [{ source: TWO_CHAT_TEST }] },
    [
      { error: { tag: "transport_error", message: "certificate verify failed", retryable: false } },
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC },
          { tool: "finish", summary: "would pass if retried", caveats: [] },
        ],
      },
    ],
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const failed = await waitStage(desktop, started.id, "failed");
      assert(failed.error && failed.error.tag === "transport_error", "a non-retryable certificate failure is not retried");
    }
  );
}


async function caseVisualRevision() {
  const direction = "Frame the score as a racing bib with a slanted stripe, oversized digits and a compact chat label.";
  const view = (body) => ({
    tool: "write_file", path: "view.tsx",
    content: `export default function View({ state }: { state: { score: number } }) { return ${body}; }\n`,
  });
  const original = '<div style={{ color: "#ffffff" }}>Chat {state.score}</div>';
  const redesigned = `<div style={{ position: "absolute", bottom: 60, left: 60, background: "#18243d",
    borderLeft: "14px solid #ff9040", transform: "skewX(-8deg)", padding: "12px 32px", color: "#ffffff" }}>
    <div style={{ fontSize: 24, letterSpacing: 4 }}>CHAT</div>
    <strong style={{ fontSize: 80 }}>{state.score}</strong>
  </div>`;
  const finish = { tool: "finish", summary: "Score overlay ready", caveats: [] };
  const logic = { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC };
  await withDesktop(
    {
      interpret: [
        { ...contractAnswer(), viewerOverlay: true },
        { outcome: "delta", viewerOverlay: true },
        { expectPrompt: ["previous answer was rejected", "use visualChange for styling"], outcome: "delta", visualChange: { direction, redesign: true } },
        { outcome: "delta", visualChange: { direction: "Change just the stripe to lime.", redesign: false } },
        { outcome: "delta", visualChange: { direction: "Make the stripe pink.", redesign: false } },
        { outcome: "delta", visualChange: { direction: "Make the stripe red.", redesign: false } },
      ],
      delta: [{ outcome: "answer", reply: "The scoring rules stay the same.", expectPrompt: [direction] }],
      acceptance: [{ source: TWO_CHAT_TEST }],
    },
    [
      { tool_calls: [logic, view(original), finish] },
      { tool_calls: [{ ...logic, content: FIXED_LOGIC.replace('"counting"', '"idle"') }, finish] },
      { tool_calls: [view(original.replace("#ffffff", "#00ffff")), finish] },
      { tool_calls: [view(redesigned), finish] },
      { tool_calls: [view(redesigned.replace("#ff9040", "#bfff40")), finish] },
      { tool_calls: [view(redesigned.replace("#ff9040", "#ff80cc")), finish] },
      { delayMs: 1500, tool_calls: [view(redesigned.replace("#ff9040", "#ff0000")), finish] },
    ],
    async (desktop, profile) => {
      async function approve(job) {
        const ready = await waitStage(desktop, job.id, "awaiting_contract");
        await desktop.rpc("creation.approve", { jobId: job.id });
        const done = await waitStage(desktop, job.id, ["done", "failed"], 90000);
        assert(done.stage === "done", "visual build delivers: " + JSON.stringify(done.error));
        return { ready, done };
      }
      const initial = await approve(await desktop.rpc("creation.start", { description: "Put a chat counter on stream." }));
      const goofId = initial.done.result.goofId;
      const dir = join(profile, "workspace", "goofs", goofId);
      const before = readFileSync(join(dir, "logic.ts"), "utf8");
      const redesign = await desktop.rpc("creation.revise", { goofId, message: "Give the counter a fresh look." });
      await waitStage(desktop, redesign.id, "awaiting_contract");
      await desktop.rpc("creation.feedback", { jobId: redesign.id, message: "Does this change scoring?" });
      await desktop.rpc("ui.start");
      await desktop.rpc("ui.click", { target: "role:button:Workbench" });
      const review = await waitFor(async () => {
        const s = await desktop.rpc("ui.snapshot", { waitMs: 80 });
        return hasElementKey(s, "creation-approve:" + redesign.id) && s.texts.includes("The scoring rules stay the same.") && s;
      }, { label: "visual revision after an answer-only turn" });
      const plan = review.elements.find(e => e.key === "workbench-plan");
      assert(plan && review.elements.some(e => e.path.startsWith(plan.path + "/") && e.text === direction),
        "the plan still includes the exact design being approved after the original proposal leaves the visible chat");
      const { ready, done } = await approve(redesign);
      assert(ready.contract.revision === initial.done.contract.revision + 1 && !ready.contract.approvedAt,
        "an unchanged visibility flag requires a corrected proposal and fresh approval");
      assert(ready.result.review.some(m => m.text === direction), "approval includes the actual design proposal");
      assertEqual(done.contract.items, initial.done.contract.items, "styling keeps every approved item");
      assert(done.contract.acceptanceDigest === initial.done.contract.acceptanceDigest, "styling reuses the frozen scenarios");
      assert(readFileSync(join(dir, "logic.ts"), "utf8") === before, "a passing but unrelated state change stays locked");
      const session = await desktop.rpc("agent.session.get", { sessionId: done.result.sessionId });
      assert(session.messages.some(m => m.role === "tool" && m.content.includes("logic.ts is locked")), "the builder sees which file is protected");
      assert(session.messages.some(m => m.role === "user" && m.content.includes(direction)), "builder receives the approved direction");
      assert(session.messages.filter(m => m.role === "user" && m.content.includes(view(original).content)).length === 1,
        "the first styling turn gets the current view once, including across repairs");
      const { events } = await desktop.rpc("creation.events", { jobId: done.id });
      const budget = log => log.find(e => e.kind === "build_started").payload;
      const full = budget((await desktop.rpc("creation.events", { jobId: initial.done.id })).events);
      assert(budget(events).viewSdkChars > 0 && budget(events).viewSdkChars === full.viewSdkChars &&
        budget(events).systemChars < full.systemChars / 2, "styling keeps the view SDK and drops unrelated references");
      const rounds = events.filter(e => e.kind === "verification").map(e => e.payload);
      assert(events.some(e => e.kind === "acceptance_reused") && rounds.length === 3 && rounds.every(r => r.testsOk)
        && rounds[0].failures.some(f => f.includes("compiled view")) && rounds[1].failures.some(f => f.includes("original edges"))
        && rounds[2].ok, "visible redesign repairs no-op and palette-only attempts: " + JSON.stringify(rounds));
      const detail = await approve(await desktop.rpc("creation.revise", { goofId, message: "Only change the stripe to lime." }));
      const edit = await desktop.rpc("agent.session.get", { sessionId: detail.done.result.sessionId });
      assert(edit.messages.find(m => m.role === "user").content.includes(view(redesigned).content),
        "a follow-up edit starts from the delivered redesign");
      assert(detail.done.contract.acceptanceDigest === done.contract.acceptanceDigest &&
        readFileSync(join(dir, "view.tsx"), "utf8").includes("#bfff40"), "a targeted color change passes without a redesign");
      const pending = await desktop.rpc("creation.revise", { goofId, message: "Make the stripe pink." });
      await waitStage(desktop, pending.id, "awaiting_contract");
      const logicPath = join(dir, "logic.ts");
      const localEdit = before + "\n// saved while staging\n";
      const barrier = join(profile, "editing");
      const goofs = join(profile, "workspace", "goofs");
      writeFileSync(barrier, "");
      try {
        await desktop.rpc("creation.approve", { jobId: pending.id });
        await waitFor(() => readdirSync(goofs).some(name => name.startsWith("." + goofId + ".") && name.endsWith(".new")),
          { timeout: 60000, label: "revision staging" });
        writeFileSync(logicPath, localEdit);
      } finally {
        unlinkSync(barrier);
      }
      const staged = await waitStage(desktop, pending.id, ["failed", "done"], 60000);
      assertEqual(staged.error?.tag, "tree_changed", "delivery checks the retired tree after staging");
      assertEqual(readFileSync(logicPath, "utf8"), localEdit, "the edited tree was restored");
      writeFileSync(logicPath, before);
      const revision = await desktop.rpc("creation.revise", { goofId, message: "Make the stripe red." });
      await waitStage(desktop, revision.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: revision.id });
      await waitStage(desktop, revision.id, "building");
      await desktop.rpc("goofs.rename", { goofId, name: "Renamed during build" });
      const conflict = await waitStage(desktop, revision.id, ["failed", "done"], 60000);
      assertEqual(conflict.error?.tag, "tree_changed", "a background revision cannot replace newer edits");
      assertEqual(JSON.parse(readFileSync(join(dir, "goof.json"), "utf8")).name, "Renamed during build", "rename survives");
      assert(readFileSync(join(dir, "view.tsx"), "utf8").includes("#bfff40"), "no part of the stale revision was installed");
    }
  );
}

async function caseOverlayReview() {
  const widgets = position =>
    `<><InfoWidget label="Time left" headline="20:00" /><InfoWidget label="Score" headline="5" ${position} />
      <div style={{opacity:0}}><InfoWidget label="Hidden" headline="0" /></div></>`;
  const view = (body) => {
    const props = body.startsWith("state.") ? "{ state }: { state: { score: number } }" : "";
    const imports = body.includes("InfoWidget") ? 'import { InfoWidget } from "@goofs/overlay-primitives";\n' : "";
    return { tool: "write_file", path: "view.tsx", content: `${imports}export default function View(${props}) { return ${body}; }\n` };
  };
  const finish = { tool: "finish", summary: "ready for review", caveats: [] };
  for (const viewerOverlay of [false, true]) {
    const item = viewerOverlay ? "Show the chat score on stream." : "Count messages privately.";
    const attempts = viewerOverlay
      ? ['<div style={{position:"fixed",inset:0,background:"black"}}>Score</div>', '<div>Debug: state.score = 0</div>',
        widgets(""), widgets('position="top-right"')]
      : ['<div>Armed</div>', "state.score > 999 ? <div>Armed</div> : null", "null"];
    await withDesktop(
      {
        interpret: [
          { ...contractAnswer(), viewerOverlay },
          { outcome: "answer", reply: "The score is shown on stream." },
          { expectPrompt: ["Can I hide the scoreboard?", "The score is shown on stream."], outcome: "delta", viewerOverlay: false, removals: ["item-1"], reply: "Removed the overlay." },
          { outcome: "delta", viewerOverlay: false, reply: "The counter will run privately." },
        ],
        acceptance: [{ source: TWO_CHAT_TEST }],
      },
      [...attempts, "null"].map((body, index) => ({
        tool_calls: [
          ...(index ? [] : [{ tool: "write_file", path: "logic.ts", content: FIXED_LOGIC }]),
          view(body), ...(body === widgets("") ? [{ tool: "validate_goof", goof_id: "show-the-chat-score-on-stream" }] : []), finish,
        ],
      })),
      async (desktop) => {
        const started = await desktop.rpc("creation.start", { description: item });
        const ready = await waitStage(desktop, started.id, "awaiting_contract");
        assert(ready.contract.viewerOverlay === viewerOverlay, "review carries the viewer graphics decision");
        await desktop.rpc("creation.approve", { jobId: started.id });
        const done = await waitStage(desktop, started.id, "done", 60000);
        const trace = await desktop.rpc("creation.trace", { jobId: started.id });
        const budget = trace.events.find(event => event.kind === "build_started").payload;
        assert((budget.viewSdkChars > 0) === viewerOverlay && budget.systemChars > budget.viewSdkChars, "only visual builds pay for the overlay SDK");
        assert(budget.maxSteps === 40 && budget.maxOutputTokens === 96000, "SDK context preserves build limits");
        const rounds = trace.events.filter(event => event.kind === "verification").map(event => event.payload);
        assert(rounds.length === attempts.length && rounds.at(-1).ok, "only the corrected overlay passes: " + JSON.stringify(rounds.map(r => r.failures)));
        const reasons = viewerOverlay ? ["opaque", "debug", "InfoWidget cards cover"] : ["No viewer graphics", "Conditional views"];
        if (viewerOverlay) {
          const check = trace.agentSteps.find(step => step.payload.tool === "goof.validate");
          assert(check?.payload.errors.some(error => error.includes("InfoWidget cards cover")),
            "the builder can see the collision before finishing");
        }
        for (const [index, reason] of reasons.entries()) {
          assert(rounds[index].testsOk && rounds[index].failures.some(f => f.startsWith("overlay:") && f.includes(reason)),
            "overlay review catches " + reason + " even when the logic passes: " + JSON.stringify(rounds[index].failures));
        }
        if (viewerOverlay) {
          const goofId = done.result.goofId;
          const instanceId = "overlay-revision";
          await desktop.rpc("instances.create", { goofId, id: instanceId });
          await desktop.rpc("instances.start", { instanceId });
          const staged = join(desktop.profile, "instances", instanceId, "view.js");
          const original = readFileSync(staged);
          const question = await desktop.rpc("creation.revise", { goofId, message: "Can I hide the scoreboard?" });
          await waitStage(desktop, question.id, "answered");
          const change = await desktop.rpc("creation.revise", {
            goofId, message: "Please remove it.",
          });
          const pending = await waitStage(desktop, change.id, "awaiting_contract");
          assert(pending.contract.viewerOverlay === false, "removing only graphics still needs approval");
          await desktop.rpc("creation.approve", { jobId: change.id });
          const hidden = await waitStage(desktop, change.id, "done");
          assert(hidden.contract.acceptanceDigest === done.contract.acceptanceDigest, "hiding graphics preserves approved scenarios");
          const revision = await desktop.rpc("creation.events", { jobId: change.id });
          assert(revision.events.some(e => e.kind === "acceptance_reused") &&
            !revision.events.some(e => e.kind === "model_call" && e.payload.stage === "acceptance") &&
            revision.events.some(e => e.kind === "verification" && e.payload.ok),
            "an unchanged frozen suite skips acceptance generation but still verifies the revision");
          assert(readFileSync(staged).equals(original), "delivery leaves a running overlay alone");
          await desktop.rpc("instances.stop", { instanceId });
          await desktop.rpc("instances.start", { instanceId });
          const verified = readFileSync(join(desktop.profile, "candidates", goofId, hidden.result.candidateId, "artifacts", "view.js"));
          assert(!verified.equals(original) && readFileSync(staged).equals(verified), "Start switches the existing instance to the approved empty overlay");
          const validation = await desktop.rpc("goofs.validate", { goofId: done.result.goofId });
          const frames = validation.report.preview?.states;
          assert(frames?.length && frames.every(frame => frame.overlay.visiblePixels === 0), "the revised goof is invisible");
        }
      }
    );
  }
}

async function caseManualBingoControl() {
  await withDesktop(
    { interpret: [{ ...contractAnswer([{ text: BINGO_ITEM_TEXT, outward: false }], "Chat Bingo"), viewerOverlay: true }], acceptance: [{ source: BINGO_TEST }] },
    [
      {
        tool_calls: [
          { tool: "write_file", path: "state.ts", content: BINGO_STATE },
          { tool: "write_file", path: "controls.ts", content: BINGO_CONTROLS.replace('id: "pick"', 'id: "other"') },
          { tool: "write_file", path: "logic.ts", content: BINGO_LOGIC },
          { tool: "write_file", path: "view.tsx", content: BINGO_VIEW },
          { tool: "write_file", path: "panel.tsx", content: BINGO_PANEL.replace("action.reset", "action.clear") },
          { tool: "finish", summary: "test a mismatched control", caveats: [] },
        ],
      },
      {
        tool_calls: [
          { tool: "write_file", path: "controls.ts", content: BINGO_CONTROLS },
          { tool: "finish", summary: "aligned the pick control", caveats: [] },
        ],
      },
      {
        tool_calls: [
          { tool: "write_file", path: "panel.tsx", content: BINGO_PANEL },
          { tool: "finish", summary: "built the manual chat bingo picker", caveats: [] },
        ],
      },
    ],
    async (desktop, profile) => {
      const started = await desktop.rpc("creation.start", { description: "Pick a chat bingo square" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const done = await waitStage(desktop, started.id, "done");
      assert(done.result.verification.ok === true, "the staged verifier accepts the manual bingo build");
      const events = await desktop.rpc("creation.events", { jobId: started.id });
      const [firstCheck, panelCheck] = events.events.filter(event => event.kind === "verification").map(event => event.payload);
      assert(!firstCheck.ok && firstCheck.failures.some(f => f.includes("runtime parity:") && f.includes("control pick")), "a simulator-only control cannot pass verification");
      assert(!panelCheck.ok && panelCheck.testsOk && panelCheck.failures.some(f => f.includes("action.clear") && f.includes("control clear")),
        "the verifier identifies an undeclared panel action even when no scenario presses it");
      assert(events.events.some((event) => event.kind === "verification" && event.payload.ok), "the real staged verifier ran and passed");
      const manifest = JSON.parse(readFileSync(join(profile, "workspace", "goofs", BINGO_GOOF_ID, "goof.json"), "utf8"));
      assert(manifest.name === "Chat Bingo", "the delivered manifest keeps the generated name");
      assert(readFileSync(join(profile, "workspace", "goofs", BINGO_GOOF_ID, "logic.test.ts"), "utf8") === BINGO_TEST.trim(), "the frozen acceptance test was installed unchanged");

      await desktop.rpc("instances.create", { goofId: BINGO_GOOF_ID, id: "bingo-check" });
      await desktop.rpc("instances.start", { instanceId: "bingo-check" });
      const initial = await desktop.rpc("instances.state", { instanceId: "bingo-check" });
      assertEqual(initial.state, { suggestions: [], selected: "", marked: false }, "the delivered goof starts with an empty board");

      await desktop.rpc("instances.event", { instanceId: "bingo-check", event: { type: "chat", user: "alice", text: "cat jumps" } });
      const first = await desktop.rpc("instances.state", { instanceId: "bingo-check" });
      assertEqual(first.state, { suggestions: ["cat jumps"], selected: "", marked: false }, "the first chat is suggested but never picked automatically");

      await desktop.rpc("instances.event", { instanceId: "bingo-check", event: { type: "chat", user: "bob", text: "dog naps" } });
      const second = await desktop.rpc("instances.state", { instanceId: "bingo-check" });
      assertEqual(second.state, { suggestions: ["cat jumps", "dog naps"], selected: "", marked: false }, "the second chat is suggested without an automatic first pick");

      await desktop.rpc("instances.controls.set", { instanceId: "bingo-check", controlId: "pick", value: "second" });
      const picked = await desktop.rpc("instances.state", { instanceId: "bingo-check" });
      assert(picked.state.selected === "dog naps" && picked.state.selected !== "cat jumps", "the explicit pick control selects the second suggestion");
      assertEqual(picked.state.suggestions, ["cat jumps", "dog naps"], "picking keeps both suggestions");

      await desktop.rpc("instances.controls.set", { instanceId: "bingo-check", controlId: "mark", value: true });
      const marked = await desktop.rpc("instances.state", { instanceId: "bingo-check" });
      assert(marked.state.marked === true && marked.state.selected === "dog naps", "the mark control marks the picked square");

      await desktop.rpc("instances.controls.set", { instanceId: "bingo-check", controlId: "reset", value: true });
      const reset = await desktop.rpc("instances.state", { instanceId: "bingo-check" });
      assertEqual(reset.state, { suggestions: [], selected: "", marked: false }, "the reset control clears suggestions, pick and mark");
    }
  );
}

async function caseCreationNarrowLayout() {
  await withDesktop(
    {
      interpret: [narrowAnswer(), narrowAnswer()],
    },
    null,
    async (desktop) => {
      const initial = await desktop.rpc("ui.start");
      assert(initial.screen === "Dashboard", "the headless UI starts on Home");
      const snapshot = async (waitMs = 120) => desktop.rpc("ui.snapshot", { waitMs });
      const waitUi = (predicate, label, timeout = 30000) =>
        waitFor(async () => {
          const current = await snapshot();
          return predicate(current) ? current : null;
        }, { timeout, interval: 100, label });
      await desktop.rpc("ui.click", { target: "role:button:Workbench" });
      await waitUi((snap) => snap.screen === "Workbench", "Workbench opens for the narrow outcome", 10000);
      const started = await desktop.rpc("creation.start", { description: NARROW_REQUEST });
      const parked = await waitStage(desktop, started.id, "blocked");
      assert(parked.result.outcome === "narrow", "the scripted narrow request parks as blocked");
      assert(
        parked.result.buildable === NARROW_BUILDABLE && parked.result.dropped === NARROW_DROPPED,
        "the narrow outcome carries the scripted buildable and dropped text"
      );
      const cardReady = (snap) => {
        const job = Array.isArray(snap.creation) && snap.creation.find((item) => item.id === started.id);
        return Boolean(
          snap.screen === "Workbench" &&
            job &&
            job.stage === "blocked" &&
            hasElementKey(snap, "creation-narrow-card") &&
            hasElementKey(snap, "creation-narrow-reason") &&
            hasElementKey(snap, "creation-narrow-dropped")
        );
      };
      const visible = await waitUi(cardReady, "narrow outcome card with stable keys", 15000);
      assertNarrowOutcomeCard(visible, "narrow outcome card at the initial width", false);
      for (const size of [
        { width: 480, height: 700 },
        { width: 900, height: 700 },
        { width: 1280, height: 800 },
      ]) {
        await desktop.rpc("ui.resize", size);
        const settled = await waitUi(
          (snap) => snap.viewport?.width === size.width && cardReady(snap),
          "narrow outcome card at " + size.width + "x" + size.height,
          10000
        );
        assertNarrowOutcomeCard(
          settled,
          "narrow outcome card at " + size.width + "x" + size.height,
          size.width < 760
        );
      }
      await desktop.rpc("ui.resize", { width: 480, height: 700 });
      const returned = await waitUi(
        (snap) => snap.viewport?.width === 480 && cardReady(snap),
        "narrow outcome card returns at 480x700",
        10000
      );
      assertNarrowOutcomeCard(returned, "narrow outcome card at 480x700 before actions", true);
      const returnedCard = narrowElement(returned, "creation-narrow-card");
      const useNarrow = cardAction(returned, returnedCard, "Use that instead");
      assert(useNarrow, "the narrow card exposes the Use that instead action for the narrow click");
      await desktop.rpc("ui.click", { target: "path:" + useNarrow.path });
      const narrowed = await waitUi((snap) => {
        const job = Array.isArray(snap.creation) && snap.creation.find((item) => item.id === started.id);
        return job && job.stage === "blocked" && job.description === NARROW_BUILDABLE && cardReady(snap);
      }, "narrow action scrolls into view and reinterprets", 15000);
      assertNarrowOutcomeCard(narrowed, "renarrowed outcome card at 480x700", true);
      const renarrowedCard = narrowElement(narrowed, "creation-narrow-card");
      const cancelNarrow = cardAction(narrowed, renarrowedCard, "Cancel");
      assert(cancelNarrow, "the renarrowed narrow card exposes the Cancel action for the cancel click");
      await desktop.rpc("ui.click", { target: "path:" + cancelNarrow.path });
      await waitUi((snap) => {
        const job = Array.isArray(snap.creation) && snap.creation.find((item) => item.id === started.id);
        return job && job.stage === "cancelled";
      }, "cancel action is reachable via scroll and cancels the job", 10000);
    }
  );
}

async function caseRussianDelivery() {
  const name = "Счётчик сообщений";
  const card = "Каждое сообщение в чате добавляет очко на экране.";
  const prompt = "Хочу счётчик сообщений на экране.";
  const behavior = "Когда зритель пишет в чат, счётчик на экране увеличивается на один.";
  const contract = contractAnswer([{ text: behavior, outward: false }], name);
  const summary = "Send a message to see the counter increase.";
  const caveat = "The overlay preview is a static capture.";
  await withDesktop(
    {
      interpret: [{ ...contract, cardDescription: card.replace(" в ", "\nв "), viewerOverlay: true, expectPrompt: ["Workbench language: Russian."] }],
      acceptance: [{ source: TWO_CHAT_TEST }],
    },
    [{ tool_calls: [
      { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC },
      { tool: "write_file", path: "view.tsx", content: 'export default function View({ state }: { state: { score: number } }) { return <div style={{ color: "#ffffff" }}>Чат {state.score}</div>; }' },
      { tool: "finish", summary, caveats: [caveat] },
    ] }],
    async desktop => {
      await desktop.rpc("settings.set", { key: "ui.language", value: "ru" });
      const { id } = await desktop.rpc("creation.start", { description: prompt });
      await waitStage(desktop, id, "awaiting_contract");
      await desktop.rpc("ui.start");
      await desktop.rpc("ui.resize", { width: 1280, height: 800 });
      await desktop.rpc("ui.click", { target: "role:button:Мастерская" });
      const screen = label => waitFor(async () => {
        const { texts } = await desktop.rpc("ui.snapshot", { waitMs: 80 });
        return texts.includes(label) ? texts : null;
      }, { timeout: 10000, label });
      const review = await screen("Одобрить и собрать");
      assert(review.includes("Оверлей для зрителей"),
        "review names the viewer overlay before approval");
      await desktop.rpc("ui.click", { target: "key:creation-approve:" + id });
      const done = await waitStage(desktop, id, "done", 60000);
      assert(done.result.summary === summary && done.result.caveats.includes(caveat), "diagnostics keep the builder notes");
      const delivered = await screen("Ваш гуф готов");
      assert(delivered.includes(name) && delivered.includes("Утверждённый план") && delivered.includes(behavior) &&
        delivered.includes("Открыть гуф"), "the approved wording stays visible beside delivery in Russian");
      assert(!delivered.includes(summary) && !delivered.includes(caveat), "delivery omits technical notes");
      assert(delivered.includes(prompt), "Workbench keeps the original request");
      for (const [target, section] of [["Назад на Главную", "your"], ["Библиотека", "library"]]) {
        await desktop.rpc("ui.click", { target });
        const texts = await waitFor(async () => {
          const { elements } = await desktop.rpc("ui.snapshot", { waitMs: 80 });
          const tile = elements.find(e => e.key?.startsWith("goof-card-" + section + "-") && e.name === "Открыть " + name);
          return tile && elements.filter(e => e.path.startsWith(tile.path + "/")).map(e => e.text);
        }, { timeout: 10000, label: target + " card" });
        assert(texts.includes(card) && !texts.includes(prompt), target + " shows the generated card rather than the request");
      }
    }
  );
}

async function caseCreationUi() {
  await withDesktop(
    {
      interpret: [
        { ...contractAnswer(), delayMs: 2500, expectPrompt: ["Workbench language: English."] },
        {
          outcome: "delta",
          name: "Wrong Rename",
          cardDescription: "Each chat message adds two points.",
          changes: [
            {
              id: "item-1",
              text: "When a viewer chats, the goof raises its score by two.",
              outward: false,
            },
          ],
          removals: [],
          additions: [],
        },
        { outcome: "answer", reply: "Each chat adds two to the score." },
      ],
      delta: [
        {
          outcome: "clarify",
          delayMs: 900,
          reply: "Should every cheer add five points, or only once per stream?",
          choices: ["Each cheer adds five points", "Only the first cheer per stream"],
        },
        { error: { tag: "transport_error", message: "Could not send this answer.", retryable: false } },
        {
          outcome: "delta",
          name: "Cheer Counter",
          cardDescription: "Chat and cheers raise the score.",
          expectPrompt: ["Each cheer adds five points", "Only the first cheer per stream"],
          reply: "I made every cheer add five points.",
          changes: [
            {
              id: "item-1",
              text: "When someone chats or cheers, the goof raises its score.",
              outward: false,
            },
          ],
          removals: [],
          additions: [],
        },
        { outcome: "answer", reply: "Yes, cheers count too.", expectPrompt: ["Does this include cheers?"] },
      ],
      acceptance: [{ source: TWO_CHAT_TEST }, { source: REVISION_UI_TEST }],
    },
    [
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC },
          { tool: "finish", summary: "built the counter", caveats: [] },
        ],
      },
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: REVISION_UI_LOGIC },
          { tool: "write_file", path: "controls.ts", content: `export const controls = [
            { id: "bonus", kind: "toggle", label: "Bonus", default: true },
            { id: "enabled", kind: "toggle", label: "Enabled", default: true },
            { id: "reset", kind: "button", label: "Reset" },
          ];` },
          { tool: "finish", summary: "changed the counter", caveats: ["internal build note"] },
        ],
      },
    ],
    async (desktop) => {
      const initial = await desktop.rpc("ui.start");
      assert(initial.screen === "Dashboard", "the headless UI starts on Home");
      const snapshot = async () => desktop.rpc("ui.snapshot", { waitMs: 80 });
      const waitUi = (predicate, label, timeout = 30000) =>
        waitFor(async () => {
          const current = await snapshot();
          return predicate(current) ? current : null;
        }, { timeout, interval: 100, label });
      const assertA11y = (snap, label) => {
        assert(snap.a11y && Array.isArray(snap.a11y.unnamedInteractive) && snap.a11y.unnamedInteractive.length === 0, label + " names every interactive control: " + JSON.stringify(snap.a11y?.unnamedInteractive?.slice(0, 5)));
      };
      const buttons = (snap, name) => snap.elements.filter(e => e.role === "button" && e.name === name);
      await desktop.rpc("ui.click", { target: "role:button:Workbench" });
      const empty = await waitUi(s => s.screen === "Workbench" && s.texts.includes("Describe your idea on Home, then review and approve it here."), "empty Workbench");
      assertEqual(buttons(empty, "New goof").length, 1, "empty Workbench offers one way to start");
      assert(!empty.texts.includes("Recent work"), "empty history stays hidden");
      await desktop.rpc("ui.click", { target: "role:button:New goof" });
      await waitUi(s => s.screen === "Dashboard", "New goof opens the Home composer");
      await desktop.rpc("ui.setInput", { key: "dashboard.prompt", value: "chats raise the score" });
      await desktop.rpc("ui.click", { target: "key:dashboard.prompt" });
      await desktop.rpc("ui.key", { key: "Enter" });
      const titled = await waitUi(
        (snap) =>
          snap.screen === "Workbench" &&
          snap.creation.some((job) => job.mode === "create" && job.stage === "interpreting" && job.name === "chats raise the score"),
        "local title while interpreting",
        5000
      );
      assert(titled.texts.includes("chats raise the score"), "Workbench labels the draft immediately");
      const review = await waitUi(
        (snap) => snap.screen === "Workbench" && snap.creation.some((job) => job.mode === "create" && job.stage === "awaiting_contract"),
        "creation contract review",
        15000
      );
      assertA11y(review, "Creation review");
      assert(!["Suggested chat triggers", "Every message", "Use a command"].some(label => review.texts.includes(label)),
        "a concrete chat request opens straight to behavior review");
      const job = review.creation.find((item) => item.mode === "create");
      assert(job.items.length === 1 && job.items[0].text === PROMPT_ITEM, "the creation UI shows the interpreted behaviour");
      assert(review.texts.includes("Review the plan") && review.texts.includes(PROMPT_ITEM), "review shows the proposed behavior");
      assert(!review.texts.includes("Creating your goof"), "review hides build progress");
      assert(buttons(review, "Approve & build").length === 1 && !buttons(review, "Update plan").length, "an untouched review offers only approval as its submit action");
      assert(job.viewerOverlay === false && review.texts.includes("Viewers won’t see an overlay."), "review explains a nonvisual goof before approval");
      assert(!review.texts.includes("Continue review"), "review reuses the Workbench detail instead of a separate screen");
      await desktop.rpc("ui.click", { target: "role:button:Home" });
      await waitUi((snap) => snap.screen === "Dashboard", "back to Home", 5000);
      await desktop.rpc("ui.click", { target: "role:button:Workbench" });
      const returned = await waitUi(
        (snap) => snap.screen === "Workbench" && snap.texts.includes("Review the plan"),
        "workbench keeps the unfinished review",
        5000
      );
      assertA11y(returned, "Workbench");
      assert(
        returned.texts.includes("chats raise the score") && returned.texts.includes("Score Counter"),
        "the Workbench lists the generated goof name and shows the unfinished creation"
      );
      const namedJob = returned.creation.find((item) => item.id === job.id);
      assert(namedJob.name === "Score Counter", "the creation snapshot carries the generated name");
      assert(!returned.texts.includes("Add sentence"), "review does not ask the streamer to edit specification sentences");
      const feedbackKey = "creation.feedback." + job.id;
      const feedbackAction = "creation-feedback:" + job.id;
      assert(!hasElementKey(returned,feedbackKey), "review hides the editor until requested");
      await desktop.rpc("ui.click", { target: "key:creation-edit:" + job.id });
      const typed = await desktop.rpc("ui.setInput", { key: feedbackKey, value: "also make every cheer add five points" });
      assert(buttons(typed, "Update plan").length === 1 && !buttons(typed, "Approve & build").length, "typed feedback replaces approval with one update action");
      const updating = await desktop.rpc("ui.click", { target: "key:" + feedbackAction });
      assert(!buttons(updating, "Approve & build").length && updating.pending.includes(feedbackAction),
        "clearing the field for submission keeps the old plan locked");
      const clarified = await waitUi(
        snap => snap.creation.some(item => item.id === job.id && item.revision === 1 && item.result?.requiresAnswer === true) &&
          snap.texts.includes("Should every cheer add five points, or only once per stream?"),
        "review clarification shown inline",
        15000
      );
      assertA11y(clarified, "Clarified review");
      assert(clarified.texts.includes("also make every cheer add five points"), "the review keeps what the streamer said");
      assertEqual(clarified.texts.filter(t => t === "Recommended").length, 1, "review recommends one answer without choosing it");
      assert(clarified.texts.includes("Draft plan") && clarified.texts.includes(PROMPT_ITEM) &&
        buttons(clarified, "Send answer")[0]?.disabled && !buttons(clarified, "Approve & build").length,
        "an unanswered question keeps the existing rules visible but unapprovable");
      const beforeEdit = await desktop.rpc("creation.get", { jobId: job.id });
      await expectRpcError(desktop.rpc("creation.edit", {
        jobId: job.id, items: [{ id: "item-1", text: "Each chat adds ten points.", outward: false }],
      }), "invalid_state");
      const afterEdit = await desktop.rpc("creation.get", { jobId: job.id });
      assertEqual(afterEdit.result, beforeEdit.result, "a direct edit leaves the same unanswered question, choices and history");
      assertEqual(afterEdit.contract, beforeEdit.contract, "a direct edit cannot replace the plan awaiting an answer");
      await expectRpcError(desktop.rpc("creation.approve", { jobId: job.id }), "invalid_state");
      const alternative = "Count only weekend cheers.";
      assert(!hasElementKey(clarified, feedbackKey), "review choices need no text box");
      await desktop.rpc("ui.click", { target: "role:radio:Something else" });
      await desktop.rpc("ui.setInput", { key: feedbackKey, value: alternative });
      await desktop.rpc("ui.click", { target: "role:radio:Each cheer adds five points" });
      const reply = await waitUi(s => buttons(s, "Send answer")[0]?.disabled === false &&
        !hasElementKey(s, feedbackKey) && s.texts.includes("Your answer: Each cheer adds five points"), "the selected answer replaces the editor");
      assert(!buttons(reply, "Approve & build").length && !buttons(reply, "Update plan").length,
        "choosing a clarification is not approval");
      const unsent = await desktop.rpc("creation.get", { jobId: job.id });
      assert(unsent.result.requiresAnswer && !unsent.contract.approvedAt && unsent.result.review.at(-1).role === "assistant",
        "selecting a radio leaves the question open");
      await desktop.rpc("ui.click", { target: "role:button:Send answer" });
      await waitUi(s => !s.pending.includes(feedbackAction) && s.texts.includes("Your answer: Each cheer adds five points") &&
        buttons(s, "Send answer")[0]?.disabled === false && !hasElementKey(s, feedbackKey), "a failed choice returns without a text box");
      assertEqual((await desktop.rpc("creation.get", { jobId: job.id })).result, beforeEdit.result,
        "failed feedback leaves the question and history unchanged");
      await desktop.rpc("ui.click", { target: "role:radio:Something else" });
      await waitUi(s => s.texts.includes("Your answer: " + alternative) && !buttons(s, "Approve & build").length,
        "a failed send preserves the alternate custom answer and approval lock");
      await desktop.rpc("ui.click", { target: "role:radio:Each cheer adds five points" });
      await waitUi(s => s.texts.includes("Your answer: Each cheer adds five points"), "the choice is still available");
      await desktop.rpc("ui.click", { target: "role:button:Send answer" });
      const refined = await waitUi(
        (snap) =>
          snap.creation.some((item) => item.id === job.id && item.revision === 2) &&
          snap.texts.includes("I made every cheer add five points."),
        "review contract updated",
        15000
      );
      assertA11y(refined, "Refined review");
      assert(refined.texts.includes("Each cheer adds five points") && !refined.elements.some(e => e.role === "radio"),
        "the submitted answer stays in history, not as a reusable choice");
      const refinedJob = refined.creation.find((item) => item.id === job.id);
      assert(refinedJob.name === "Cheer Counter", "feedback can update the generated name");
      assert(
        refined.texts.includes("Cheer Counter") &&
          refined.texts.includes("When someone chats or cheers, the goof raises its score."),
        "the updated name and behaviour are shown as plain language"
      );
      await waitUi(s => !s.pending.includes(feedbackAction) && buttons(s, "Approve & build").length === 1,
        "the updated plan is available for approval or another question");
      await desktop.rpc("ui.click", { target: "key:creation-edit:" + job.id });
      await desktop.rpc("ui.setInput", { key: feedbackKey, value: "Does this include cheers?" });
      await desktop.rpc("ui.click", { target: "role:button:Update plan" });
      const explained = await waitUi(s => s.creation.some(item => item.id === job.id && item.revision === 2 &&
          item.result?.requiresAnswer === false) && s.texts.includes("Yes, cheers count too."),
        "a plain explanation keeps the existing version reviewable");
      assert(buttons(explained, "Approve & build").length === 1 && !buttons(explained, "Send answer").length &&
        !explained.elements.some(e => e.role === "radio"), "an answer without a question cannot strand the review");
      await desktop.rpc("ui.click", { target: "key:creation-approve:" + job.id });
      const done = await waitUi(
        (snap) => snap.screen === "Workbench" && snap.creation.some((item) => item.id === job.id && item.stage === "done"),
        "creation UI build done",
        45000
      );
      const doneJob = done.creation.find((item) => item.id === job.id);
      assert(doneJob.items[0].text === "When someone chats or cheers, the goof raises its score.", "approving builds the updated contract");
      assert(done.texts.includes("Your goof is ready"), "the creation UI shows the delivered goof");
      assert(done.texts.includes("Approved plan") && done.texts.includes(doneJob.items[0].text) &&
        !done.texts.includes("built the counter") && !hasElementKey(done, "workbench-conversation"),
        "delivery keeps the approved plan in view without a history dialog");
      const turns = ["also make every cheer add five points", "Should every cheer add five points, or only once per stream?",
        "Each cheer adds five points", "I made every cheer add five points.", "Does this include cheers?", "Yes, cheers count too."];
      assertEqual(done.texts.filter(t => turns.includes(t)), turns, "all questions and answers survive delivery in order");
      assertEqual(buttons(done, "Open goof").length, 1, "delivery offers a single route into Studio");
      assert(buttons(done, "Back to Home").length === 1, "delivery keeps the return path");
      const namedManifest = JSON.parse(readFileSync(join(desktop.profile, "workspace", "goofs", "chats-raise-the-score", "goof.json"), "utf8"));
      assert(namedManifest.name === "Cheer Counter", "the built goof uses the regenerated name");
      assertEqual(namedManifest.description, "Chat and cheers raise the score.", "review updates the saved card description");
      const feedbackEvents = await desktop.rpc("creation.events", { jobId: job.id });
      assert(
        feedbackEvents.events.some((event) => event.kind === "contract_clarified") &&
          feedbackEvents.events.some((event) => event.kind === "contract_refined"),
        "review feedback and updates are traced"
      );
      assert(
        !feedbackEvents.events.some(
          (event) => event.kind === "model_call" && event.payload.stage === "title"
        ),
        "naming the draft needs no separate model call"
      );
      await desktop.rpc("ui.click", { target: "role:button:Open goof" });
      const studio = await waitUi(
        (snap) => snap.screen === "Goof Studio" && snap.focus.goofId === "chats-raise-the-score" &&
          (hasElementKey(snap, "cancel-setup") || snap.rehearsal?.goofId === snap.focus.goofId),
        "open created goof",
        15000
      );
      if (studio.workspace !== "Configure") await desktop.rpc("ui.click", { target: "key:configure" });
      await waitUi(s => hasElementKey(s, "cancel-setup"), "Configure opens");
      await desktop.rpc("ui.click", { target: "key:studio-options" });
      await waitUi(s => hasElementKey(s, "studio-options-list") && buttons(s, "Ask for a change").length &&
        buttons(s, "Rename goof").length, "Studio configuration actions", 5000);
      assert(
        !studio.texts.includes("A new panel version is ready") &&
          !studio.texts.includes("This goof includes a control panel"),
        "the created goof applies its control panel without a consent step"
      );
      const panel = await desktop.rpc("panel.compile", { goofId: "chats-raise-the-score" });
      assert(panel.status === "active" && panel.needsConsent === false, "the delivered control panel is active");
      await desktop.rpc("ui.click", { target: "role:button:Rename goof" });
      await waitUi(s => hasElementKey(s, "studio.name") && buttons(s, "Save name").length, "rename goof form", 5000);
      await desktop.rpc("ui.setInput", { key: "studio.name", value: "Score Keeper" });
      await desktop.rpc("ui.click", { target: "role:button:Save name" });
      const renamed = await waitUi(
        (snap) => snap.goofs.some((goof) => goof.id === "chats-raise-the-score" && goof.name === "Score Keeper"),
        "goof renamed",
        10000
      );
      assert(renamed.texts.includes("Configure Score Keeper"), "the studio header shows the new goof name");
      const renamedManifest = JSON.parse(readFileSync(join(desktop.profile, "workspace", "goofs", "chats-raise-the-score", "goof.json"), "utf8"));
      assert(renamedManifest.name === "Score Keeper", "renaming the goof updates goof.json");
      const invalidRename = await desktop.rpc("goofs.rename", { goofId: "chats-raise-the-score", name: "   " }).then(() => null, (error) => error);
      assert(invalidRename && invalidRename.code === "invalid_request", "a goof rename rejects an empty name");
      await desktop.rpc("ui.click", { target: "key:cancel-setup" });
      await desktop.rpc("ui.click", { target: "key:mode:Rehearse" });
      const firstPractice = await waitUi(s => s.rehearsal?.goofId === "chats-raise-the-score", "original rehearsal");
      const instanceId = "control-revision";
      await desktop.rpc("instances.create", { goofId: "chats-raise-the-score", id: instanceId });
      await desktop.rpc("instances.start", { instanceId });
      await desktop.rpc("instances.controls.set", { instanceId, controlId: "enabled", value: false });
      await desktop.rpc("instances.stop", { instanceId });
      await desktop.rpc("ui.click", { target: "key:configure" });
      await waitUi(s => hasElementKey(s, "cancel-setup"), "reopen Configure");
      await desktop.rpc("ui.click", { target: "key:studio-options" });
      await waitUi(s => buttons(s, "Ask for a change").length, "ask for a revision from Setup options");
      await desktop.rpc("ui.click", { target: "role:button:Ask for a change" });
      await waitUi(snap => snap.screen === "Workbench" && snap.texts.includes("Back to Studio"), "open revision workspace", 5000);
      await desktop.rpc("ui.setInput", { key: "studio.change", value: "make each chat add two" });
      await desktop.rpc("ui.click", { target: "role:button:Send" });
      const revisionReview = await waitUi(
        (snap) => snap.creation.some((item) => item.mode === "revise" && item.stage === "awaiting_contract"),
        "revision contract review",
        15000
      );
      assertA11y(revisionReview, "Revision review");
      const revisionJob = revisionReview.creation.find((item) => item.mode === "revise");
      assert(revisionReview.texts.includes("Review the plan"), "the Workbench shows the revision contract review");
      assert(revisionJob.items.find((item) => item.id === "item-1").text.includes("raises its score by two"), "the revision review shows the changed sentence");
      const revisionKey = "creation.feedback." + revisionJob.id;
      await desktop.rpc("ui.click", { target: "key:creation-edit:" + revisionJob.id });
      const edit = await desktop.rpc("ui.setInput", { key: revisionKey, value: "make it three" });
      assert(buttons(edit, "Update plan").length === 1 && !buttons(edit, "Approve change").length, "a revision draft blocks approval");
      const cleared = await desktop.rpc("ui.setInput", { key: revisionKey, value: "   " });
      assert(!buttons(cleared, "Approve change").length && buttons(cleared, "Update plan")[0]?.disabled, "whitespace cannot send or approve");
      await desktop.rpc("ui.click", { target: "key:creation-discard:" + revisionJob.id });
      await desktop.rpc("ui.click", { target: "key:creation-approve:" + revisionJob.id });
      const revisionDone = await waitUi(
        (snap) => snap.creation.some((item) => item.id === revisionJob.id && item.stage === "done"),
        "revision UI done",
        45000
      );
      assert(revisionDone.texts.includes("The new version is ready"), "the studio shows the delivered revision");
      assert(!revisionDone.texts.some(text => /changed the counter|internal build note/.test(text)), "Studio keeps technical build details out of the conversation");
      const goofDir = join(desktop.profile, "workspace", "goofs", "chats-raise-the-score");
      assert(readFileSync(join(goofDir, "logic.ts"), "utf8").includes("score + 2"), "the revision UI installs the updated logic");
      const revisionManifest = JSON.parse(readFileSync(join(goofDir, "goof.json"), "utf8"));
      assert(revisionManifest.name === "Score Keeper", "revising an existing goof keeps its user-visible name");
      assertEqual(revisionManifest.description, "Each chat message adds two points.", "a revision refreshes the card");
      const question = "How does the counter work after that change? If someone sends two messages in a row, do both of them count, and does the score update immediately or only after the next person sends a message? Please explain what happens without changing anything else.";
      await desktop.rpc("ui.setInput", { key: "studio.change", value: question });
      await desktop.rpc("ui.click", { target: "role:button:Send" });
      const answered = await waitUi(
        (snap) => snap.creation.some((item) => item.mode === "revise" && item.stage === "answered"),
        "answer-only revision",
        15000
      );
      assert(answered.texts.includes("make each chat add two") && answered.texts.includes(question), "Studio keeps previous requests visible");
      for (const width of [1280, 480]) {
        await desktop.rpc("ui.resize", { width, height: 800 });
        const layout = await waitUi(snap => snap.viewport.width === width && snap.texts.includes(question), "Studio message layout", 10000);
        const message = layout.elements.find(row => row.text === question);
        const bubble = layout.elements.find(row => row.index === message?.parent);
        assert(message && bubble, "Studio shows the complete message in a bubble");
        assertTextFitsCard(bubble, message, "Studio request at " + width, true);
        assert(elementTargetBounds(bubble).x1 <= width + LAYOUT_TOLERANCE, "the bubble fits the viewport");
      }
      assert(answered.texts.includes("Answered — nothing changed") && answered.texts.includes("Each chat adds two to the score."), "the studio shows the answer without a version");
      await desktop.rpc("ui.click", { target: "role:button:Back to Studio" });
      await waitUi(s => s.screen === "Goof Studio", "return to revised Studio");
      await desktop.rpc("ui.click", { target: "key:cancel-setup" });
      await desktop.rpc("ui.click", { target: "key:mode:Rehearse" });
      await waitUi(s => s.rehearsal?.controls?.bonus === true && s.rehearsal.id !== firstPractice.rehearsal.id,
        "rehearsal uses the new build");
      await desktop.rpc("ui.click", { target: "role:button:Send example" });
      await waitUi(s => s.rehearsal?.messages === 1 && s.rehearsal.changes.includes("score: 2") &&
        s.texts.some(t => t.includes("score: 2")), "revised chat scores two in practice");
      const started = await desktop.rpc("instances.start", { instanceId });
      assert(started.controls.bonus === true && !("intensity" in started.controls), "Live starts with revised controls");
      assertEqual(started.controls.enabled, false, "compatible saved controls survive the revision");
      await desktop.rpc("instances.controls.set", { instanceId, controlId: "bonus", value: false });
      await expectRpcError(desktop.rpc("instances.controls.set", { instanceId, controlId: "intensity", value: 3 }), "control_unknown");
    }
  );
}

function leftoverCandidateDirs(root) {
  const found = [];
  if (!existsSync(root)) return found;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const path = join(dir, entry.name);
      if (entry.name === "source" || entry.name === "artifacts" || entry.name === "scratch") found.push(path);
      walk(path);
    }
  };
  walk(root);
  return found;
}

async function caseDiagnosticPrivacy() {
  for (const enabled of ["0", "1"]) {
    const profile = tempDir("goofs-e2e-private-diagnostics-");
    const env = writeScripts(profile, { interpret: [contractAnswer(), contractAnswer()] }, null);
    const desktop = await startDesktop({ profile, env: {
      ...env, GOOFS_DIAGNOSTICS: enabled, GOOFS_DIAGNOSTIC_CONTENT: "1",
    } });
    try {
      const brief = "Display a silver counter with three stars";
      const marker = "sensitive-test-value";
      for (const description of [brief, "The password is " + marker]) {
        const job = await desktop.rpc("creation.start", { description });
        await waitStage(desktop, job.id, "awaiting_contract");
        await desktop.rpc("creation.cancel", { jobId: job.id });
      }
      const dir = join(profile, "diagnostics");
      const files = existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith(".jsonl")) : [];
      if (enabled === "0") {
        assert(files.length === 0, "disabling diagnostics also disables private excerpts");
        continue;
      }
      const content = files.filter(name => name.startsWith("content-"));
      assert(content.length > 0, "opt-in brief capture writes a separate stream");
      for (const file of files) {
        const data = readFileSync(join(dir, file), "utf8");
        assert(!data.includes(marker), "sensitive briefs are skipped");
        assert(data.includes(brief) === content.includes(file), "only private capture contains the ordinary brief");
      }
    } finally {
      await desktop.close();
    }
  }
}

async function caseBrokenEarlyExitingSidecar() {
  const profile = tempDir("goofs-e2e-creation-broken-sidecar-");
  linkProfileResources(profile);
  const sidecarPath = join(profile, "resources", "sidecar.mjs");
  const sidecarStat = lstatSync(sidecarPath);
  assert(
    sidecarStat.isFile() && !sidecarStat.isSymbolicLink(),
    "the disposable profile sidecar is a regular file, not a symlink"
  );
  assert(sidecarStat.nlink === 1, "the disposable profile sidecar is not a shared hard link");
  const realProfile = realpathSync(profile);
  assert(
    realpathSync(sidecarPath) === join(realProfile, "resources", "sidecar.mjs"),
    "the disposable profile sidecar resolves inside the test profile"
  );
  const markerPath = join(profile, "candidates", "broken-sidecar-spawns.log");
  writeFileSync(
    sidecarPath,
    `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(markerPath)}, "spawn\\n");\nprocess.stderr.write("broken sidecar exits before answering");\nprocess.exit(7);\n`
  );
  const env = writeScripts(
    profile,
    {
      interpret: [contractAnswer()],
      acceptance: [{ source: TWO_CHAT_TEST }, { source: TWO_CHAT_TEST }],
    },
    null
  );
  const desktop = await startDesktop({ profile, env: { ...env, GOOFS_DIAGNOSTICS: "1" } });
  try {
    const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
    await waitStage(desktop, started.id, "awaiting_contract");
    await desktop.rpc("creation.approve", { jobId: started.id });
    const failed = await waitStage(desktop, started.id, "failed");
    assertEqual(failed.error?.tag, "sidecar_failed", "an early exiting sidecar fails the job as sidecar_failed");
    const message = String(failed.error?.message ?? "");
    assert(!message.includes("\n"), "the sidecar failure reports one failure instead of cascading calls on a dead child");
    assert((message.match(/sidecar/g) ?? []).length <= 1, "the sidecar failure carries no dead child reuse symptoms");

    const { events } = await desktop.rpc("creation.events", { jobId: started.id });
    const acceptanceCalls = events.filter(
      (event) => event.kind === "model_call" && event.payload.stage === "acceptance"
    );
    assertEqual(acceptanceCalls.length, 1, "a sidecar failure does not regenerate the acceptance tests");
    assert(!events.some((event) => event.kind === "acceptance_rejected"), "a sidecar failure is not recorded as an acceptance rejection");
    assert(!events.some((event) => event.kind === "acceptance_frozen"), "no acceptance is frozen after the sidecar fails");
    assert(!events.some((event) => event.kind === "build_started"), "no build starts after the sidecar fails");

    const spawns = existsSync(markerPath)
      ? readFileSync(markerPath, "utf8").trim().split("\n").filter(Boolean)
      : [];
    assertEqual(spawns.length, 1, "the broken sidecar is spawned once and not reused after exiting");
    const dir = join(profile, "diagnostics");
    const metadata = readdirSync(dir).filter(name => name.startsWith("events-"))
      .map(name => readFileSync(join(dir, name), "utf8")).join("\n");
    assert(!metadata.includes("broken sidecar exits before answering"), "the checker stderr is private");
    const rows = metadata.split("\n").filter(Boolean).map(line => JSON.parse(line));
    const candidate = rows.find(row => row.jobId === started.id && row.candidateId)?.candidateId;
    const checker = rows.filter(row => row.candidateId === candidate);
    assert(candidate && checker.some(row => row.event === "sidecar.request" && row.outcome === "error" &&
      row.sidecarRequestId && !row.requestId), "the failed checker request is scoped to the job candidate");
    assert(checker.some(row => row.event === "sidecar.exit" && !row.success &&
      (row.exitCode === 7 || row.signal === 9)), "the checker exit or sandbox shutdown is recorded");

    assertEqual(leftoverCandidateDirs(join(profile, "candidates")), [], "the failed acceptance candidate files are cleaned up");
    const candidates = await desktop.rpc("goofs.candidates", { goofId: "chats-raise-the-score" });
    assert(
      Array.isArray(candidates) && candidates.every((candidate) => candidate.status === "rejected"),
      "the failed acceptance candidate is not left staging or ready"
    );
  } finally {
    await desktop.close();
  }
}

export default async function run() {
  await caseDiagnosticPrivacy();
  await caseBrokenEarlyExitingSidecar();
  await caseInterpretAndEdits();
  await caseOverlappingFeedback();
  await caseAcceptanceRetryFailure();
  await caseUnknownTrigger();
  await caseBuildRepairAndDeniedTestWrite();
  await caseReceiptRollback();
  await caseDraftConflict();
  await caseTwitchAcceptance();
  await caseValidationFeedbackAndMetrics();
  await caseIncompleteBuild();
  await caseStalledCheck();
  await caseStuck();
  await caseBudgetStop();
  await caseCancel();
  await caseRestartAwaitingAndInterrupted();
  await caseTargetRevision();
  await caseRevisionControlAlignment();
  await caseModelRetryAndLength();
  await caseNonRetryableFailure();
  await caseOverlayReview();
  await caseVisualRevision();
  await caseManualBingoControl();
  await caseCreationNarrowLayout();
  await caseCreationUi();
  await caseRussianDelivery();
}
