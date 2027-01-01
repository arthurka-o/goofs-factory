import { appendFileSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { chromiumExecutable } from "../lib/browser.mjs";
import { assert, assertEqual, expectRpcError, tempDir, waitFor } from "../lib/util.mjs";
import { writeScripts } from "./creation-flow.mjs";
import { conversation, goal } from "./creation-brief.mjs";

const id = "when-someone-scores-make-a-guy-yell-goal";
const grant = { action: "tts.speak", resource: "tts", effect: "allow" };
const write = (path, content) => ({ tool: "write_file", path, content });
const submit = (...writes) => ({ tool_calls: [...writes, { tool: "finish", summary: "Announce a goal", caveats: [] }] });
const manifest = permissions => write("goof.json", JSON.stringify({
  goofApi: 1, id, name: goal.plan.name, version: "0.1.0", entry: "logic.ts", state: "state.ts",
  controls: "controls.ts", view: "view.tsx", panel: "panel.tsx", scenarios: ["logic.test.ts"],
  integrations: ["tts"], permissions,
}));
const controls = write("controls.ts", `export const controls = [
  { id: "goal", label: "Goal", kind: "button" },
  { id: "decoy", label: "Other", kind: "button" },
];`);
const panel = (action = "goal", attributes = "") => write("panel.tsx", `import { ui } from "@goofs/goof-sdk/panel";
export default function Panel() {
  return <ui.screen title="Goal Announcer">
    <ui.column>
      <ui.stat label="Announcements" bind="state.score" />
      <ui.button id="shout" label="Goal" action="action.${action}" ${attributes} />
    </ui.column>
  </ui.screen>;
}
`);
const call = `await ctx.tts.speak({ text: "GOAL!" });`;
const command = `event.type === "chat" && event.message.body === "!nice"`;
const button = `event.type === "control" && event.id === "goal"`;
const logic = (speak = call, condition = button, extra = "") => write("logic.ts", `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";
export default defineGoof<State>({
  name: "${id}",
  initialState: { score: 0, label: "idle", active: false },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (${condition}) {
        await ctx.setState({score: ctx.state.score + 1});
        ${speak}
      }
      ${extra}
    }
  },
});
`);
const source = event => `export const scenarios = [
  {id:"item-1",steps:[{event:${JSON.stringify(event)},expect:[{path:"score",equals:1}]}]}
];`;
const roll = [
  submit(write("logic.test.ts", "export const scenarios = [];"), controls, panel(), manifest([grant]), logic("")),
  submit(logic(call.replace("GOAL!", "WRONG!"))),
  submit(logic(call.replace('text: "GOAL!"', 'text: "GOAL!", voice: "invented"'))),
  submit(logic(call + call)),
  submit(logic(call, button + ` || event.type === "chat"`)),
  submit(logic(call + `ctx.clock.schedule("again", 2000);`, button, `if (event.type === "timer") { ${call} }`)),
  submit(logic(), manifest([])),
  submit(manifest([grant]), panel("goal", `disabled={true}`)),
  submit(panel("decoy")),
  submit(panel("goal", `visible={{ $bind: "state.active" }}`)),
  submit(panel()),
];
const faults = [
  "observed 0 outward", "speech text differs", "configured voice", "observed 2 outward", "unrelated chat", "wait after trigger",
  "speech denied", "no visible, enabled", "sends decoy", "no visible, enabled",
];
const answers = [
  { question: "Which voice?", line: "GOAL!", name: "Goal Announcer" },
  { question: "What triggers it?", effect: goal.plan.effect },
  { input: goal.plan.input, viewerOverlay: false },
  { reply: "Only the button can announce it.", expectPrompt: ["GOAL!", "button"] },
  { line: "NICE!", input: { kind: "chat", value: "!nice", quote: "chat types !nice" }, expectPrompt: ["GOAL!", "button"] },
  { line: "OK!", expectPrompt: ["NICE!", "!nice"] },
];

export function replayGoal() {
  const agent = [
    { tool_calls: [controls, panel(), manifest([grant]), logic()] },
    { tool_calls: [{ tool: "validate_goof", goof_id: id }] },
    submit(),
  ];
  return {
    creation: {
      conversation: [
        ...answers.slice(0, 2),
        {input:{...goal.plan.input, value:"Cheer"}, viewerOverlay:false},
        { reply: "The Goal button is in Studio." },
        { input: {...goal.plan.input, quote:"Studio button label to Goal"}, viewerOverlay: false, summary: "Announce a goal." },
      ],
    },
    agent,
  };
}

async function deliver(d, job) {
  assert(job.stage === "awaiting_contract", "the plan is ready: " + JSON.stringify(job.error));
  await conversation(d).approve(job);
  const completed = await waitFor(async () => {
    const j = await d.rpc("creation.get", {jobId: job.id});
    return ["done", "failed", "blocked", "awaiting_contract", "interrupted"].includes(j.stage) && j;
  }, {timeout: 150000, label: "verify approved behavior"});
  const {events} = await d.rpc("creation.events", {jobId: job.id});
  const rounds = events.filter(e => e.kind === "verification").map(e => e.payload);
  assert(completed.stage === "done", "delivery: " + JSON.stringify([completed.stage, completed.error, rounds.map(r => r.failures)]));
  return {completed, events, rounds};
}

export async function checkPrivateControls() {
  const profile = tempDir("goofs-private-controls-");
  const description = "Private Plus and Reset buttons. Plus adds one to my counter and Reset sets it to zero. No graphics.";
  const scenario = (id, steps) => ({id, steps: steps.map(([id, score]) => ({
    event: {type:"control", id, value:true}, expect:[{path:"score", equals:score}],
  }))});
  const tests = [scenario("item-1", [["plus",1],["plus",2]]), scenario("item-2", [["plus",1],["reset",0]])];
  const creation = {
    conversation: [{
      name: "My counter", input: {kind:"button", value:"Plus", quote:"Plus and Reset buttons"}, viewerOverlay:false,
      items: [{text:"Each press of Plus adds one.", outward:false}, {text:"Pressing Reset sets the count to zero.", outward:false}],
    }],
    acceptance:[{source:"export const scenarios = " + JSON.stringify(tests) + ";"}],
  };
  const labels = ["Plus", "Reset"];
  const files = [
    write("controls.ts", `export const controls = ${JSON.stringify(labels.map(label => ({id:label.toLowerCase(),label,kind:"button"})))};`),
    write("panel.tsx", `import { ui } from "@goofs/goof-sdk/panel";
      export default function Panel() {return <ui.screen title="My counter"><ui.column>
        <ui.stat label="Attempts" bind="state.score"/>
        <ui.button label="Plus" action="action.plus"/><ui.button label="Reset" action="action.reset"/>
      </ui.column></ui.screen>;}`),
    logic("", `event.type === "control" && event.id === "plus"`,
      `if (event.type === "control" && event.id === "reset") await ctx.setState({score:0});`),
  ];
  const badTask = write("logic.ts", files[2].content.replace("await ctx.setState({score:0});",
    '{ await ctx.setState({score:0}); throw new Error("reset task failed"); }'));
  const wrongButton = write("panel.tsx", files[1].content.replace("action.reset", "action.plus"));
  const brokenReset = write("logic.ts", files[2].content.replace("score:0", "score:1"));
  const agent = [{
    expectSystem: ["# Private controls", "GoofContext", "ControlEvent", "ctx.nextEvent()", "ui.button", "stateContract"],
    excludeSystem: ["TwitchBindings", "ChatEvent", "tts.speak", "view.md", "ObsBindings", "LlmBindings", "audio.play"],
    ...submit(files[0], wrongButton, brokenReset),
  }, submit(files[2]), submit(files[1], badTask), submit(files[2])];
  const d = await startDesktop({ profile, env: writeScripts(profile, creation, agent) });
  try {
    const { events, rounds } = await deliver(d, await conversation(d).start(description));
    assert(rounds.length === 4 && rounds[0].failures.some(f => f.includes("sends plus, expected reset")) &&
      rounds[0].signature === rounds[1].signature && rounds[2].failures.some(f => f.includes("runner task failed")) &&
      rounds[3].observations.some(o => o.via === "panel" && o.ok && o.steps === 4),
      "the panel exercises both buttons; declared actions alone miss a miswired reset: " + JSON.stringify(rounds));
    const build = events.find(e => e.kind === "build_started").payload;
    assert(build.reference === "privateControls" && build.systemChars < 10000 && !build.viewSdkChars,
      "a confirmed private panel keeps just the local SDK: " + JSON.stringify(build));
  } finally { await d.close(); }
}

export async function checkLocalDisplay() {
  const profile = tempDir("goofs-local-display-");
  const description = "Press the Goal button and show my score in orange on the overlay.";
  const creation = {
    conversation: [{ name: goal.plan.name, input: { ...goal.plan.input, quote: "Goal button" },
      viewerOverlay: true, items: [{ text: "Press Goal to count up on the viewer overlay.", outward: false }] }],
    acceptance: [{ source: source({ type: "control", id: "goal", value: true }) }],
  };
  const display = write("view.tsx", `import type { State } from "./state";
    export default function View({state}: {state:State}) {
      return state.score ? <span style={{color:"orange",fontSize:"192px"}}>{state.score}</span> : null;
    }`);
  const agent = [{
    expectSystem: ["Anchor", "InfoWidget", "ChatEvent", "ctx.clock", "ui.button", "stateContract"],
    excludeSystem: ["TwitchBindings", "ObsBindings", "tts.speak", "audio.play", "empty view"],
    ...submit(controls, panel(), logic("",button.replace('"goal"', '"decoy"')), display),
  }, submit(write("logic.ts",logic("",button.replace('"goal"', '"decoy"')).content.replace("score: 0", "score: 1"))),
    submit(logic(""), write("view.tsx","export default function View() { return null; }")),
    submit(display)];
  const d = await startDesktop({ profile, env: writeScripts(profile, creation, agent) });
  try {
    const { events, rounds } = await deliver(d, await conversation(d).start(description));
    assert(rounds.length === 4 && rounds[0].failures.some(f => f.includes("score")) &&
      rounds[1].failures.some(f => f.includes("without pressing")) &&
      rounds[2].failures.some(f => f.includes("no visible")) && rounds[3].ok,
      "a preset count and a blank viewer do not prove the button works: " + JSON.stringify(rounds.map(r => r.failures)));
    const build = events.find(e => e.kind === "build_started").payload;
    assert(build.reference === "localDisplay" && build.systemChars < 21500 && build.viewSdkChars > 0,
      "a local display retains the view, panel, clock and state guidance: " + JSON.stringify(build));
  } finally { await d.close(); }
}

async function checkLiteralChat() {
  const profile = tempDir("goofs-exact-message-");
  const description = "Count only the exact chat message !nice in my private panel.";
  const step = { type: "chat", message: { id: "c", author: "Kai", body: "!nice" } };
  const creation = {
    conversation: [{ name: "Nice", input: { kind: "chat", value: "!nice", quote: "exact chat message !nice" },
      viewerOverlay: false, items: [{ text: "Count !nice in chat. Ignore !NICE and !NICER. Show the latest chat message.", outward: false }] }],
    acceptance: [{ source: "export const scenarios = " + JSON.stringify([{
      id: "item-1", steps: [
        { event: step, expect: [{path:"label",equals:"!nice"}] },
        { atMs:1, expect:[{path:"score",equals:1}] },
        { event: {type:"chat",message:{id:"z",author:"Zen",body:"!nice "}} },
      ],
    }]) + ";" }],
  };
  const show = write("panel.tsx", panel().content.replace(/<ui.button[^>]+\/>/, ""));
  const counts = condition => logic("", condition, `if (event.type === "chat") await ctx.setState({label:event.message.body});`);
  const agent = [
    submit(show, counts(command.replace("body", "body.trimEnd()"))),
    submit(counts(command.replace(' === "!nice"', '.startsWith("!nice")'))),
    submit(counts(command.replace("body", "body.trimStart()"))),
    submit(counts(command.replace("body", "body.toLowerCase()"))),
    submit(counts(command)),
  ];
  const d = await startDesktop({ profile, env: writeScripts(profile, creation, agent) });
  try {
    const { rounds } = await deliver(d, await conversation(d).start(description));
    const issues = ["trailing space", "extra words", "leading space", "different case"];
    assert(rounds.length === 5 && issues.every((issue, i) => rounds[i].failures.some(f => f.includes(issue))) && rounds[4].ok,
      "an earlier echo cannot hide a later false point for near matches: " + JSON.stringify(rounds.map(r => r.failures)));
  } finally { await d.close(); }
}

async function checkChatArgument() {
  const profile = tempDir("goofs-command-");
  const description = "Count !vote followed by a choice in chat on my private panel.";
  const step = body => ({ type: "chat", message: { id: "c", author: "Kai", body } });
  const creation = {
    conversation: [{ name: "Voting", viewerOverlay: false, input: { kind: "command", value: "!vote", quote: "!vote followed by a choice" },
      items: [{ text: "Each !vote followed by a choice adds one to the count." }] }],
    acceptance: [{ source: source(step("!vote")) }, {
      source: source(step("!vote blue")), expectPrompt: ["Exercise the approved input", "non-empty argument"],
    }],
  };
  const show = write("panel.tsx", panel().content.replace(/<ui.button[^>]+\/>/, ""));
  const counts = test => logic("", `event.type === "chat" && ${test}`);
  const agent = [
    submit(show, counts(`event.message.body.startsWith("!vote")`)),
    submit(counts(`event.message.body.startsWith("!vote ")`)),
    submit(counts(`event.message.body.startsWith("!vote ") && event.message.body.slice(6).trim().length > 0`)),
  ];
  const d = await startDesktop({ profile, env: writeScripts(profile, creation, agent) });
  try {
    const ready = await conversation(d).start(description);
    assert(ready.contract?.items[0].example.input.kind === "command", "a command with a choice is not a literal message");
    const { rounds, events } = await deliver(d, ready);
    assert(events.some(e => e.kind === "acceptance_rejected") && rounds.length === 3 &&
      rounds[0].failures.some(f => f.includes("missing argument")) && rounds[1].failures.some(f => f.includes("blank argument")) &&
      rounds[2].ok, "a bare or blank command cannot prove an argument was received: " + JSON.stringify(rounds.map(r => r.failures)));
  } finally { await d.close(); }
}

async function checkMixedPanel() {
  const profile = tempDir("goofs-mixed-panel-");
  const description = "Count !add in chat or !ADD. Reset clears the count but keeps the sender of the latest chat message.";
  const chat = { type: "chat", message: { id: "c1", author: "Lee", body: "!add" } };
  const chatStep = { event: chat, expect: [{ path: "score", equals: 1 }, { path: "label", equals: "Lee" }] };
  const steps = [chatStep, { event: { type: "control", id: "reset", value: true },
    expect: [{ path: "score", equals: 0 }, { path: "label", equals: "Lee" }] }];
  const creation = {
    conversation: [{ name: "Latest", input: {kind: "chat", value: "!add", quote: "!add in chat"}, viewerOverlay: false,
      items: [{ text: "Count !add or !ADD. Always show the latest sender, even for other chat." }, { text: "Reset clears only the count." }] }],
    acceptance: [{ source: "export const scenarios = " + JSON.stringify([
      { id: "item-1", steps: [chatStep] }, { id: "item-2", steps },
    ]) + ";" }],
  };
  const setup = write("controls.ts", controls.content.replaceAll("goal", "reset").replaceAll("Goal", "Reset"));
  const reset = write("panel.tsx", panel("reset").content.replace('label="Goal"', 'label="Reset"'));
  const other = write("panel.tsx", reset.content.replace("action.reset", "action.decoy"));
  const clear = `if (event.type === "control" && event.id === "reset") await ctx.setState({score:0});`;
  const count = logic("", command.replace('event.message.body === "!nice"', '["!add","!ADD"].includes(event.message.body)'),
    clear + `if (event.type === "chat") await ctx.setState({label:event.message.author});`);
  const preset = write("logic.ts", count.content.replace('score: 0, label: "idle"', 'score: 1, label: "Lee"')
    .replace('["!add","!ADD"]', '["!wrong"]'));
  const alsoName = write("logic.ts", count.content.replace("{score:0}", '{score:0,label:""}'));
  const meta = { ...JSON.parse(manifest([]).content), integrations: [],
    id: description.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48).replace(/-$/, "") };
  const unrelated = { ...meta, integrations: ["obs"],
    permissions: [{ action: "obs.stream.stop", resource: "obs/stream", effect: "allow" }] };
  const agent = [
    submit(setup, other, count),
    submit(reset, alsoName),
    submit(count, write("goof.json", JSON.stringify(unrelated))),
    submit(write("goof.json", JSON.stringify(meta)), preset),
    submit(count),
  ];
  const d = await startDesktop({ profile, env: writeScripts(profile, creation, agent) });
  try {
    const { rounds, events } = await deliver(d, await conversation(d).start(description));
    assert(rounds.length === 5 && rounds[0].failures.some(f => f.includes("sends decoy, expected reset")) &&
      rounds[1].failures.some(f => f.includes("label")) && rounds[2].failures.some(f => f.includes("obs.stream.stop") && f.includes("approved")) &&
      rounds[3].failures.some(f => f.includes("without any matching")) && rounds[4].ok,
      "chat can be the primary input without hiding a miswired Reset or lost progress: " + JSON.stringify(rounds.map(r => r.failures)));
    assert(events.find(e => e.kind === "build_started").payload.reference === "core",
      "a panel that also needs chat keeps the full non-visual reference");
  } finally { await d.close(); }
}

export async function checkEventFamilies() {
  const firstTry = (via, steps) => via === "clock"
    ? "export const scenarios = " + JSON.stringify([{ id: "item-1", steps: [
        { atMs: 0, event: { type: "chat", message: { id: "m", author: "A", body: "start" } } }, ...steps,
      ] }]) + ";"
    : source({ type: "control", id: "bogus", value: true });
  const cases = [
    {
      via: "clock",
      description: "After two seconds use TTS to say GOAL!",
      input: { kind: "clock", value: "2000", quote: "After two seconds" },
      steps: [{ atMs: 900, expect: [{ path: "score", equals: 0 }] },
        { atMs: 2000, expect: [{ path: "score", equals: 1 }] }],
      condition: `event.type === "timer" && event.id === "due"`,
      start: `ctx.clock.schedule("intermediate", 1250); ctx.clock.schedule("due", 2000);`,
      early: `if (event.type === "timer" && event.id === "intermediate") { ${call} }`,
    },
    {
      via: "twitch",
      description: "On Twitch redemption use TTS to say GOAL!",
      input: { kind: "event", value: "twitch.redemption", quote: "Twitch redemption" },
      steps: [{ event: { type: "custom", name: "twitch.redemption", payload: { redemptionId: "test", reward: "Cheer", userName: "Ada" } },
        expect: [{ path: "score", equals: 1 }] }],
      condition: `event.type === "custom" && event.name === "twitch.redemption" && (event.payload as {reward?: string}).reward === "Cheer"`,
      permission: { action: "twitch.events.read", resource: "twitch/events", effect: "allow" },
    },
    {
      via: "chat",
      description: "When chat sends !goal use TTS to say GOAL! after one second.",
      input: { kind: "chat", value: "!goal", quote: "chat sends !goal" },
      steps: [{ atMs: 0, event: { type: "chat", message: { id: "c", author: "Ben", body: "!goal" } } },
        { atMs: 1000, expect: [{ path: "score", equals: 1 }] }],
      condition: `event.type === "timer" && event.id === "due"`,
      extra: `if (event.type === "chat" && event.message.body === "!goal") ctx.clock.schedule("due", 1000);`,
      constraint: "after one second",
    },
  ];
  for (const spec of cases) {
    const { description, input, via, steps, permission, condition } = spec;
    const profile = tempDir("goofs-observe-" + via + "-");
    const trigger = description.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48).replace(/-$/, "");
    const meta = JSON.parse(manifest([grant, ...permission ? [permission] : []]).content);
    if (permission) meta.integrations.push("twitch");
    const candidate = (speech, before = "") => {
      const file = logic(speech, condition, !speech && spec.early ? spec.early : spec.extra);
      return write(file.path, file.content.replace("for (;;)", (spec.start ?? "") + before + "\n    for (;;)"));
    };
    const creation = {
      conversation: [{ name: goal.plan.name, input, viewerOverlay: false, line: "GOAL!", effect: { kind: "tts" },
        condition: spec.constraint, items: [{ text: description, outward: true }] }],
      acceptance: [
        { source: via === "twitch"
          ? source({ type: "custom", name: "twitch.redemption", payload: { redemptionId: "test", rewardTitle: "Cheer" } })
          : firstTry(via, steps) },
        { source: "export const scenarios = " + JSON.stringify([{ id: "item-1", steps }]) + ";",
          expectPrompt: via === "twitch" ? ["payload fields or types differ from Live", `"reward":"Hydrate"`] : ["Exercise the approved input"] },
      ],
    };
    const agent = [
      submit(write("goof.json", JSON.stringify({ ...meta, id: trigger })), candidate("", spec.early ? "" : call)),
      submit(candidate(call)),
    ];
    const d = await startDesktop({ profile, env: writeScripts(profile, creation, agent) });
    try {
      const { rounds, events } = await deliver(d, await conversation(d).start(description));
      assert(events.filter(e => e.kind === "acceptance_rejected").length === 1 &&
        events.filter(e => e.kind === "model_call" && e.payload.stage === "acceptance").length === 2,
        via + " uses corrected generated scenarios rather than the fixed speech shortcut");
      assert(rounds.length === 2 && !rounds[0].ok && rounds[0].failures.some(f => f.includes("observed none")) &&
        rounds[1].observations.some(o => o.via === via && o.calls === 1 && o.ok),
        via + " rejects speech before the approved input even though the state assertion passes: " + JSON.stringify(rounds));
    } finally { await d.close(); }
  }
}

export async function checkStopDeadline() {
  const profile = tempDir("goofs-stop-trigger-");
  const description = "Start a 30 second countdown. Every time someone types HOLD give me another second. If it hits zero, end my stream.";
  const stop = { effect: { kind: "obs.stream.stop", quote: "If it hits zero, end my stream" },
    items: [
      { text: "Start at 30 seconds and stop the broadcast at zero.", outward: true },
      { text: "HOLD extends the countdown by one second without stopping the broadcast.", outward: false },
    ],
    viewerOverlay: false };
  const creation = {
    conversation: [
      { ...stop, input: { kind: "chat", value: "HOLD", quote: "Every time someone types HOLD give me another second" } },
      { ...stop, input: { kind: "clock", value: "30000", quote: "30 second countdown" }, expectPrompt: ["Correction for input", "clock"] },
    ],
    acceptance: [{ source: `export const scenarios = [{id:"item-1", steps:[
      {atMs:29999, expect:[{path:"score",equals:0}]}, {atMs:30000, expect:[{path:"score",equals:1}]}
    ]},{id:"item-2",steps:[
      {atMs:1000,event:{type:"chat",message:{id:"h",author:"Sue",body:"HOLD"}},expect:[{path:"score",equals:0}]},
      {atMs:30000,expect:[{path:"score",equals:0}]},{atMs:31000,expect:[{path:"score",equals:1}]}
    ]}];` }],
  };
  const meta = { ...JSON.parse(manifest([{ action: "obs.stream.stop", resource: "obs/stream", effect: "allow" }]).content),
    integrations: ["obs"], id: description.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48).replace(/-$/, "") };
  const signalled = `event.type === "chat" && event.message.body === "HOLD"`;
  const due = `event.type === "timer" && event.id === "stop"`;
  const stopCall = "await ctx.obs.stopStream();";
  const code = logic(stopCall, due, `if (${signalled}) { deadline += 1000; ctx.clock.schedule("stop", deadline - ctx.clock.now()); }`);
  const start = `let deadline = ctx.clock.now() + 30000; ctx.clock.schedule("stop", 30000);`;
  const agent = [
    submit(write("goof.json", JSON.stringify(meta)), write(code.path, code.content.replace("for (;;)", start + stopCall + "for (;;)"))),
    submit(write(code.path, code.content.replace(stopCall, stopCall + stopCall).replace("for (;;)", start + "for (;;)"))),
    submit(write(code.path, code.content.replace("deadline += 1000;", stopCall + "deadline += 1000;").replace("for (;;)", start + "for (;;)"))),
    submit(write(code.path, code.content.replace("for (;;)", start + "for (;;)"))),
  ];
  const d = await startDesktop({ profile, env: writeScripts(profile, creation, agent) });
  try {
    const ready = await conversation(d).start(description);
    assert(ready.contract?.items[0].example.input.kind === "clock" && !ready.contract.approvedAt,
      "adding time cannot authorize a chat-triggered stop");
    const { rounds } = await deliver(d, ready);
    assert(rounds.length === 4 && rounds[0].failures.some(f => f.includes("before the 30000ms deadline")) &&
      rounds[1].failures.some(f => f.includes("more than one broadcast stop")) &&
      rounds[2].failures.some(f => f.includes("directly on chat")) &&
      rounds[3].observations.some(o => o.via === "clock" && o.ok && o.calls === 1),
      "a second stop at the right moment cannot hide an early broadcast stop: " + JSON.stringify(rounds.map(r => r.failures)));
  } finally { await d.close(); }
}

async function checkDelayedInput() {
  const profile = tempDir("goofs-delayed-request-");
  const description = "When chat types !goal, use TTS to say GOAL! after one second.";
  const chat = body => ({ type: "chat", message: { id: body, author: "Bob", body } });
  const steps = [{ atMs: 0, event: chat("!goal") }, { atMs: 500, event: chat("hello") },
    { atMs: 1000, expect: [{ path: "score", equals: 1 }] }];
  const creation = {
    conversation: [{ name: "Delayed goal", input: { kind: "chat", value: "!goal", quote: "chat types !goal" },
      effect: { kind: "tts" }, condition: "after one second", line: "GOAL!", viewerOverlay: false,
      items: [{ text: description, outward: true }] }],
    acceptance: [{ source: "export const scenarios = " + JSON.stringify([{ id: "item-1", steps }]) + ";" }],
  };
  const meta = JSON.parse(manifest([grant]).content);
  meta.id = description.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48).replace(/-$/, "");
  const due = `event.type === "timer" && event.id === "due"`;
  const schedule = `ctx.clock.schedule("due", 1000);`;
  const early = logic(call, due);
  const correct = logic(call, due, `if (event.type === "chat" && event.message.body === "!goal") ${schedule}`);
  const agent = [
    submit(write("goof.json", JSON.stringify(meta)), write(early.path, early.content.replace("for (;;)", schedule + "for (;;)"))),
    submit(correct),
  ];
  const d = await startDesktop({ profile, env: writeScripts(profile, creation, agent) });
  try {
    const { rounds } = await deliver(d, await conversation(d).start(description));
    assert(rounds.length === 2 && rounds[0].failures.some(f => f.includes("without the trigger")) &&
      rounds[1].observations.some(o => o.via === "chat" && o.ok && o.calls === 1),
      "a timer on startup is not caused by !goal, and unrelated chat does not cancel the real delayed action");
  } finally { await d.close(); }
}

async function checkPollRequest() {
  const profile = tempDir("goofs-observe-poll-");
  const description = "Press the Goal button to create a Twitch poll. Then fetch the list of polls.";
  const create = { name: "Goal poll", input: { ...goal.plan.input, quote: "Goal button" }, viewerOverlay: false,
    effect: { kind: "twitch.poll.manage", quote: "create a Twitch poll" }, items: [
      { text: "Press Goal to create a poll.", outward: true },
      { text: "Read the poll list after creating it.", outward: true },
    ] };
  const tests = ["item-1", "item-2"].map(id => ({
    id, steps: [{ event: { type: "control", id: "goal", value: true }, expect: [{ path: "score", equals: 1 }] }],
  }));
  const readEffect = { kind: "twitch.poll.manage", value: "read", quote: "fetch the list of polls" };
  const proposal = { ...create, effect: { ...create.effect, value: "create" } };
  const creation = { conversation: [create, { ...proposal, expectPrompt: ["Correction for effect"] },
    proposal, { ...proposal, also: [{ effect: readEffect }], expectPrompt: ["Correction for effect"] }],
    acceptance: [{ source: "export const scenarios = " + JSON.stringify(tests) + ";" }] };
  const access = { action: "twitch.poll.manage", resource: "twitch/poll", effect: "allow" };
  const meta = { ...JSON.parse(manifest([access]).content), integrations: ["twitch"],
    id: description.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48).replace(/-$/, "") };
  const excess = { ...meta, integrations: ["twitch", "obs"], permissions: [
    access, { action: "obs.stream.stop", resource: "obs/stream", effect: "allow" },
  ] };
  const read = `await ctx.twitch.poll.manage({action:"read"});`;
  const poll = `await ctx.twitch.poll.manage({title:"Goal?",options:["Yes","No"],durationSeconds:30});`;
  const agent = [
    submit(controls, panel(), write("goof.json", JSON.stringify(meta)), logic(read)),
    submit(logic(poll + read), write("goof.json", JSON.stringify(excess))),
    submit(logic(poll), write("goof.json", JSON.stringify(meta))),
    submit(logic(read + poll)),
    submit(logic(poll + read)),
  ];
  const d = await startDesktop({ profile, env: writeScripts(profile, creation, agent) });
  try {
    const c = conversation(d);
    const incomplete = await c.start(description);
    assert(incomplete.error?.path === "effect" && !incomplete.contract, "a second outward action needs its own example");
    const ready = await c.start(description);
    assert(ready.contract.items[1].example.effect.value.operation === "read", "the second operation belongs to the second rule");
    const { rounds } = await deliver(d, ready);
    assert(rounds.length === 5 && rounds[0].failures.some(f => f.includes("twitch.poll.manage (create)")) &&
      rounds[1].failures.some(f => f.includes("obs.stream.stop")) &&
      rounds[2].failures.some(f => f.includes("twitch.poll.manage (read)")) &&
      rounds[3].failures.some(f => f.includes("following item-1")) &&
      rounds[4].observations.filter(o => o.calls === 2 && o.via === "panel" && o.ok).length === 2,
      "poll creation and reading need separate proof, and neither permits a stream stop: " + JSON.stringify(rounds.map(r => r.failures)));
  } finally { await d.close(); }
}

async function checkRepeatedEffect() {
  const profile = tempDir("goofs-observe-repeat-");
  const description = "Press the Goal button and send GOAL! twice with text-to-speech.";
  const repeat = { kind: "tts", quote: "text-to-speech" };
  const creation = {
    conversation: [{ ...goal.plan, input: { ...goal.plan.input, quote: "Goal button" },
      condition: "twice", effect: repeat, also: [{ effect: repeat, line: "GOAL!" }],
      items: [{ text: "Press Goal to say GOAL!.", outward: true }, { text: "Repeat GOAL! once.", outward: true }] }],
    acceptance: [{ source: "export const scenarios = " + JSON.stringify(["item-1", "item-2"].map(id => ({
      id, steps: [{ event: { type: "control", id: "goal", value: true }, expect: [{ path: "score", equals: 1 }] }],
    }))) + ";" }],
  };
  const meta = JSON.parse(manifest([grant]).content);
  meta.id = description.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48).replace(/-$/, "");
  const agent = [submit(controls, panel(), write("goof.json", JSON.stringify(meta)), logic(call)), submit(logic(call + call))];
  const d = await startDesktop({ profile, env: writeScripts(profile, creation, agent) });
  try {
    const { rounds } = await deliver(d, await conversation(d).start(description));
    assert(rounds.length === 2 && rounds[0].failures.some(f => f.includes("following item-1")) &&
      rounds[1].observations.every(o => o.ok), "one simulated call cannot prove two requests: " + JSON.stringify(rounds.map(r => r.failures)));
  } finally { await d.close(); }
}

async function checkBrowserEvidence() {
  const chromium = process.env.GOOFS_CHROMIUM || process.env.GOOFS_BROWSER || chromiumExecutable();
  if (process.platform !== "linux" || !chromium) return;
  const profile = tempDir("goofs-preview-evidence-");
  const browser = join(profile, "capture-browser");
  writeFileSync(browser, `#!/bin/sh
set -eu
for arg in "$@"; do
  case "$arg" in --screenshot=*) png=\${arg#--screenshot=} ;; --dump-dom) dump=yes ;; esac
done
test -n "$png" && test "$dump" = yes
echo capture >> "$0.runs"
"$CAPTURE_BROWSER" "$@" > "$0.dom"
case "$(cat "$0.mode")" in
  missing) exit 0 ;;
  malformed) echo '<pre id="preview-report">{"ready":true}</pre>'; exit 0 ;;
  unreadable) printf 'incomplete' > "$png" ;;
esac
cat "$0.dom"
`, { mode: 0o700 });
  const d = await startDesktop({ profile, env: { GOOFS_CHROMIUM: browser, CAPTURE_BROWSER: chromium } });
  try {
    const goofId = "audio-matrix";
    cpSync(join(repoRoot, "e2e", "fixtures", goofId), join(profile, "workspace", "goofs", goofId), { recursive: true });
    const check = async (mode, expected) => {
      writeFileSync(browser + ".mode", mode);
      writeFileSync(browser + ".runs", "");
      const { ok, report } = await d.rpc("goofs.validate", { goofId });
      const frames = report.preview?.states;
      assert(frames?.length && frames.length === readFileSync(browser + ".runs", "utf8").trim().split("\n").length,
        "read the DOM and pixels from one browser invocation per snapshot");
      if (expected) {
        assert(!ok && report.previewStatus === "failed" && frames.every(frame => frame.errors.some(e => e.includes(expected))),
          "reject " + mode + " preview evidence: " + JSON.stringify(frames.map(f => f.errors)));
      } else {
        assert(ok && report.preview.ok && frames.every(f => f.screenshot && f.overlay?.totalPixels === 1280 * 720),
          "the real browser returns a readable image and handshake");
      }
    };
    await check("clean");
    await check("missing", "no preview report");
    await check("malformed", "report is malformed");
    await check("unreadable", "unreadable");
  } finally { await d.close(); }
}

async function checkScopedAccess() {
  const profile = tempDir("goofs-exact-access-");
  const extra = { action: "twitch.chat.send", resource: "twitch/chat", effect: "allow" };
  const unrelated = JSON.parse(manifest([grant, extra]).content);
  unrelated.integrations.push("twitch");
  const agent = [
    submit(controls, panel(), write("goof.json", JSON.stringify(unrelated)), logic()),
    submit(manifest([grant])),
  ];
  const d = await startDesktop({ profile, env: writeScripts(profile, { conversation: answers.slice(0, 3) }, agent) });
  try {
    const c = conversation(d);
    const ready = await c.feedback(await c.feedback(await c.start(goal.description), goal.voice), goal.signal);
    const { rounds } = await deliver(d, ready);
    assert(rounds.length === 2 && rounds[0].failures.some(f => f.includes("chat.send") && f.includes("approved")),
      "a single spoken line cannot ask for access to send chat: " + JSON.stringify(rounds.map(r => r.failures)));
  } finally { await d.close(); }
}

async function checkRecording() {
  const profile = tempDir("goofs-recording-");
  const description = "When chat types !duck play my own uploaded quack recording once. No visuals.";
  const goofId = description.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48).replace(/-$/, "");
  const input = { kind: "chat", quote: "When chat types !duck", value: "!duck" };
  const requested = { name: "Quack", input, viewerOverlay: false,
    effect: { kind: "audio.play", quote: "play my own uploaded quack recording once" } };
  const test = body => source({ type: "chat", message: { id: "c", author: "Bob", body } });
  const duplicate = "Each exact !duck in chat plays the uploaded recording once.";
  const creation = {
    conversation: [requested, { ...requested, items: [{ text: duplicate, outward: true }] },
      { changes: [{id:"item-1", text:"Play my clip once per exact !duck.", outward:true}] },
      {input: {kind:"chat", value:"!goose", quote:"chat command to !goose"}}],
    acceptance: [{ source: test("!duck") }, { source: test("!goose") }],
  };
  const meta = { ...JSON.parse(manifest([]).content), id: goofId, name: "Quack", integrations: ["audio"],
    permissions: ["quack", "unrelated"].map(cue => ({ action: "audio.play", resource: "audio/" + cue, effect: "allow" })) };
  const field = { id: "sound", group: "ready.audio", label: "Duck", kind: "select", options: ["quack"], default: "quack" };
  const fields = (...defs) => write("controls.ts", `export const controls = ${JSON.stringify(defs)};`);
  const sound = cue => `await ctx.audio.play({cue: ${cue}, volume: 0.7});`;
  const play = sound("String(ctx.controls.sound)");
  const say = phrase => logic(phrase, command.replace("!nice", "!duck"));
  const files = [
    write("goof.json", JSON.stringify(meta)),
    write("sounds.json", JSON.stringify(["quack", "unrelated"].map(id => ({
      id, layers: [{ kind: "noise", durationMs: 200 }],
    })))),
  ];
  const agent = [
    { ...submit(...files, say(sound('"quack"'))),
      expectSystem: ["ready.audio", "ctx.audio.play", "AudioPlayRequest", "ChatEvent", "sounds.json"],
      excludeSystem: ["TwitchBindings", "ObsBindings", "LlmBindings", "tts.speak", "InfoWidget"] },
    submit(fields(field, { ...field, id: "other", label: "Other" }), say(play)),
    submit(fields(field), say(sound('"unrelated"'))),
    submit(say(play + play)),
    submit(logic(play, command.replace("!nice", "!duck").replace('=== "!duck"', '.startsWith("!duck")'))),
    submit(say(play.replace("volume: 0.7", "volume: 0.7, loop: true"))),
    submit(say(play.replace("volume: 0.7", "volume: 0"))),
    submit(write("logic.ts", say(`if (event.atMs - previous >= 1000) { previous = event.atMs; ${play} }`)
      .content.replace("for (;;)", "let previous = -1000; for (;;)"))),
    submit(say(play)),
    submit(write("logic.test.ts", test("!goose")), logic(play, command.replace('event.message.body === "!nice"', '["!duck","!goose"].includes(event.message.body)'))),
    submit(logic(play, command.replace("!nice", "!goose"))),
  ];
  const d = await startDesktop({ profile, env: writeScripts(profile, creation, agent) });
  try {
    const c = conversation(d);
    const inferred = await c.start(description);
    assert(inferred.result.setup === "clip" && inferred.contract.items[0].example.direct &&
      inferred.contract.items[0].text.includes("!duck"), "the exact request supplies the missing recording rule");
    const repeated = await c.start(description);
    assert(repeated.contract.items[0].example.direct && repeated.contract.items[0].text === duplicate,
      "a model-supplied recording sentence retains the same independent checks");
    const ready = await c.feedback(repeated, "Make the sentence shorter.");
    assert(ready.contract.items[0].example.direct && ready.contract.items[0].example.effect.kind === "clip",
      "a wording change retains the one-play check");
    const { rounds, events } = await deliver(d, ready);
    assert(events.some(e => e.kind === "model_call" && e.payload.stage === "acceptance"),
      "the recording still uses generated scenarios");
    const build = events.find(e => e.kind === "build_started").payload;
    assert(build.reference === "recording" && build.systemChars < 12000 && !build.viewSdkChars,
      "recording setup and playback need only the cue, trigger and panel references: " + JSON.stringify(build));
    const faults = ["ready.audio", "ready.audio", "ready.audio", "observed 2", "unrelated chat", "without looping", "volume", "rapid repeat"];
    assert(rounds.length === faults.length + 1 &&
      faults.every((issue, i) => rounds[i].failures.some(f => f.includes(issue))) &&
      rounds.at(-1).observations.some(o => o.via === "chat" && o.calls === 3 && o.ok),
      "reject broken recording slots and inaudible, repeating or missed requests: " + JSON.stringify(rounds.map(r => r.failures)));
    const revision = await c.settled((await d.rpc("creation.revise", {
      goofId, message: "Change the chat command to !goose instead. Retire !duck."
    })).id);
    const changed = await deliver(d, revision);
    assert(changed.rounds.length === 2 && changed.rounds[0].failures.some(f => f.includes("retired chat")) &&
      changed.rounds.at(-1).ok, "recheck the retired command: " + JSON.stringify(changed.rounds.map(r => r.failures)));
  } finally { await d.close(); }
}

async function checkSpeechDelivery(d, delivered) {
  const { completed, events } = delivered;
  const source = completed.contract.acceptanceSource;
  assert(source.includes("expectSpeech") && events.some(e => e.kind === "acceptance_frozen" && e.payload.hostExamples) &&
    !events.some(e => e.kind === "model_call" && e.payload.stage === "acceptance"),
    "the host covers a single fixed line without an acceptance model call");
  const build = events.find(e => e.kind === "build_started").payload;
  assert(build.reference === "speech" && build.systemChars < 12000 && !build.viewSdkChars, "only speech and panel references");
  const session = await d.rpc("agent.session.get", { sessionId: completed.result.sessionId });
  assert(session.messages.some(m => m.role === "tool" && m.content.includes("logic.test.ts is locked")),
    "the speech suite stays locked for creation and revision");
  assertEqual(readFileSync(join(d.profile, "workspace", "goofs", completed.goofId, "logic.test.ts"), "utf8"),
    source, "the installed file matches the host source");
}

async function checkSpeechAssertions(d, goofId) {
  const file = join(d.profile, "workspace", "goofs", goofId, "logic.test.ts");
  const original = readFileSync(file, "utf8");
  const simulate = () => d.rpc("runner.scenario", { goofId });
  try {
    for (const invalid of ["one", [" "], [1], null]) {
      writeFileSync(file, original.replace('"expectSpeech":[]', '"expectSpeech":' + JSON.stringify(invalid)));
      await expectRpcError(simulate(), "goofs_scenario_shape");
    }
    writeFileSync(file, original.replace('"expectSpeech":[]', '"expectSpeech":["NICE!"]'));
    const early = await simulate();
    assert(!early.ok && early.results[0].failures.some(s => s.includes("step 1") && s.includes("expectSpeech")),
      "silence cannot satisfy an expected call at startup");
    writeFileSync(file, original.replace('"expectSpeech":["NICE!"]', '"expectSpeech":[]'));
    const wrong = await simulate();
    assert(!wrong.ok && wrong.results[0].failures.some(s => s.includes("step 2") && s.includes("expectSpeech")),
      "an unexpected request fails even when the script updates its own state");
  } finally { writeFileSync(file, original); }
  assert((await simulate()).ok, "the original installed scenario still runs");
}

async function checkPracticeAndPackage(d, goofId) {
  const pkg = await d.rpc("goofs.export", { goofId });
  const staged = await d.rpc("goofs.import", { bytesBase64: pkg.bytesBase64 });
  assert(staged.preview?.tests.length === 1 && staged.preview.tests[0].status === "passed", "the exported suite runs on import");
  await d.rpc("goofs.importDecide", { sessionId: staged.id, decision: "decline", consents: [] });
  await d.rpc("ui.start");
  const snapshot = async (label, condition) => waitFor(async () => {
    const s = await d.rpc("ui.snapshot", { waitMs: 100 });
    return condition(s) && s;
  }, { label, timeout: 18000 });
  const click = async name => {
    const find = s => s.elements.find(e => e.name === name && !e.disabled && e.role === "button");
    const s = await snapshot(name, find);
    await d.rpc("ui.click", { target: "path:" + find(s).path });
  };
  await click("Library");
  await click("Open Goal Announcer");
  const initial = await snapshot("private example", s => s.rehearsal?.takes.length === 1);
  assert(initial.rehearsal.muted && initial.texts.some(t => t.includes("!nice")), "the first example is the approved exact message");
  await click("Try a situation");
  await click("Play");
  await snapshot("observed rehearsal", s => s.rehearsal?.feedback.endsWith("Complete") && s.rehearsal.messages === 2);
}

async function checkFailedUpgrade(profile, base) {
  const goofId = base.goofId;
  const d = await startDesktop({ profile, env: writeScripts(profile, { conversation: [{ line: "BACK!" }] },
    [submit(logic(call.replace("GOAL!", "BACK!")))]) });
  const db = new DatabaseSync(join(profile, "goofs.db"));
  try {
    const saved = () => ({
      settings: db.prepare("SELECT key, value FROM settings WHERE key IN (?,?) ORDER BY key")
        .all("goof.contract." + goofId, "goof.install." + goofId),
      contract: db.prepare("SELECT * FROM goof_contracts WHERE goof_id = ?").all(goofId),
      workspace: db.prepare("SELECT version, digest FROM goof_workspace WHERE goof_id = ?").get(goofId),
      files: ["logic.test.ts", "logic.ts"].map(name => readFileSync(join(profile, "workspace", "goofs", goofId, name), "utf8")),
    });
    const before = saved();
    assert(before.settings.length === 2 && before.contract.length === 1 && before.workspace.digest === base.result.treeSha256,
      "the first goof has a saved installation, pinned tree and frozen suite");
    const c = conversation(d);
    const { id } = await d.rpc("creation.revise", { goofId, message: "Say BACK! instead." });
    const ready = await c.settled(id);
    db.exec(`CREATE TRIGGER reject_update_receipt BEFORE INSERT ON creation_events
      WHEN NEW.kind = 'delivered' BEGIN SELECT RAISE(ABORT, 'no test receipt'); END`);
    await c.approve(ready);
    const failed = await waitFor(async () => {
      const job = await d.rpc("creation.get", {jobId:id});
      return ["failed", "done"].includes(job.stage) && job;
    }, { label: "failed update", timeout: 30000 });
    db.exec("DROP TRIGGER reject_update_receipt");
    const { events } = await d.rpc("creation.events", { jobId: id });
    assert(failed.error?.tag === "storage_error" && events.some(e => e.kind === "verification" && e.payload.ok) &&
      !events.some(e => e.kind === "delivered"), "the injected failure happens after verification, before delivery");
    assertEqual(saved(), before, "the failed update restores the previous tree, tests, contract and installation");
  } finally { db.close(); await d.close({ keepProfile: true }); }
}

async function checkInheritedAccess() {
  const profile = tempDir("goofs-legacy-access-");
  const original = source({ type: "control", id: "goal", value: true });
  const contract = { outcome: "contract", name: goal.plan.name, reason: "", viewerOverlay: false,
    items: [{ text: "Press Goal to count and announce the point.", outward: true }] };
  const old = await startDesktop({ profile, env: writeScripts(profile,
    { interpret: [contract], acceptance: [{ source: original }] },
    [submit(controls, panel(), manifest([grant]), logic())]) });
  let base;
  try {
    base = (await deliver(old, await conversation(old).start(goal.description))).completed;
    assert(!base.contract.items[0].example, "the older outward rule predates typed examples");
  } finally { await old.close({ keepProfile: true }); }

  const change = { input: { kind: "chat", value: "!nice", quote: "chat says !nice" },
    additions: [{ text: "Count an extra point when chat says !nice.", outward: false }] };
  const event = { type: "chat", message: { id: "n", author: "Bob", body: "!nice" } };
  const next = { id: "item-2", steps: [{ event, expect: [{ path: "score", equals: 1 }] }] };
  const expanded = original.replace(/\s*\];\s*$/, ",\n  " + JSON.stringify(next) + "\n];");
  const extra = { action: "obs.stream.stop", resource: "obs/stream", effect: "allow" };
  const saved = JSON.parse(readFileSync(join(profile, "workspace", "goofs", base.goofId, "goof.json")));
  const access = write("goof.json", JSON.stringify({ ...saved, integrations: ["tts", "obs"], permissions: [grant, extra] }));
  const d = await startDesktop({ profile, env: writeScripts(profile, {
    conversation: [change], acceptance: [{ source: expanded }],
  }, [
    submit(access, logic(call, button, `if (${command}) await ctx.setState({score: ctx.state.score + 1});`)),
    submit(write("goof.json", JSON.stringify(saved))),
  ]) });
  try {
    const job = await d.rpc("creation.revise", { goofId: base.goofId, message: "Also count a point when chat says !nice." });
    const plan = await conversation(d).settled(job.id);
    assert(plan.contract?.items[1]?.example?.input.value === "!nice" && !plan.contract.items[0].example,
      "the legacy behavior stays intact next to the explicit trigger");
    const { rounds } = await deliver(d, plan);
    assert(rounds.length === 2 && rounds[0].failures.some(f => f.includes("obs.stream.stop")) && rounds[1].ok,
      "an untyped inherited rule keeps the original permission, not a new broadcast stop: " + JSON.stringify(rounds.map(r => r.failures)));
  } finally { await d.close(); }
}

async function checkMixedRevision() {
  const profile = tempDir("goofs-expanded-speech-");
  const ready = answers.slice(0, 3);
  const creation = { conversation: ready };
  const app = await startDesktop({ profile, env: writeScripts(profile, creation,
    [submit(controls, panel(), manifest([grant]), logic())]) });
  let base;
  try {
    const c = conversation(app);
    const item = await c.feedback(await c.feedback(await c.start(goal.description), goal.voice), goal.signal);
    assert(item.contract.items[0].example.direct, "the baseline is a single fixed line");
    base = (await deliver(app, item)).completed;
  } finally { await app.close({ keepProfile: true }); }

  await checkFailedUpgrade(profile, base);
  const original = base.contract.acceptanceSource;
  const message = "Keep the button. Also say NICE! via TTS when chat types !goal.";
  const more = { condition: "when chat types !goal", line: "NICE!",
    input: { kind: "chat", value: "!goal", quote: "chat types !goal" }, effect: { kind: "tts" },
    additions: [{ text: "When chat types !goal, say NICE! once using TTS.", outward: true }] };
  const chat = { type: "chat", message: { id: "m", author: "Bob", body: "!goal" } };
  const second = { id: "item-2", steps: [{ event: chat, expect: [{ path: "score", equals: 1 }] }] };
  const expanded = original.replace(/\s*\];\s*$/, ",\n  " + JSON.stringify(second) + "\n];");
  const spaced = expanded.replace("in Studio", "in  Studio");
  assert(expanded !== spaced, "the inherited sentence has a literal space");
  const tampered = expanded.replaceAll('"expectSpeech":["GOAL!"]', '"expectSpeech":[]');
  const speech = `if (${command.replace("!nice", "!goal")}) { await ctx.setState({score: ctx.state.score + 1}); ${call.replace("GOAL!", "NICE!")} }`;
  const agent = [
    submit(write("logic.test.ts", tampered), logic(call, button, speech)),
    submit(write("logic.test.ts", spaced)),
    submit(write("logic.test.ts", expanded)),
    submit(logic(call, button, speech)),
    submit(logic(call, button, speech.replace("NICE!", "BRAVO!"))),
  ];
  const chatChange = { line: "BRAVO!", changes: [
    { id: "item-2", text: "When chat types !goal, say BRAVO! once using TTS.", outward: true },
  ] };
  const d = await startDesktop({ profile, env: writeScripts(profile,
    { conversation: [more, chatChange], acceptance: [{ source: expanded }, { source: expanded }] }, agent) });
  try {
    const old = await d.rpc("runner.scenario", { goofId: base.goofId });
    assert(old.ok && old.results[0].calls[0].args.text === "GOAL!", "restart still uses the original version after rollback");
    const start = await d.rpc("creation.revise", { goofId: base.goofId, message });
    const plan = await conversation(d).settled(start.id);
    const { completed, events, rounds } = await deliver(d, plan);
    const build = events.find(e => e.kind === "build_started").payload;
    assert(build.reference === "speech" && build.systemChars < 12000 && !build.viewSdkChars,
      "adding a spoken chat trigger keeps the speech guide while the new rule still gets its own generated scenario");
    assert(events.filter(e => e.kind === "model_call" && e.payload.stage === "acceptance").length === 1 &&
      completed.result.revisionDelta.unchangedIds.join() === "item-1" && completed.contract.items[0].example.direct,
      "new behavior uses generated tests but the old rule and its host suite survive");
    assert(rounds.length === 3 && rounds.slice(0, 2).every(r => r.failures.some(f => f.includes("unchanged scenario item-1 was modified"))) &&
      completed.contract.acceptanceSource.includes(original.split("\n")[1]) &&
      rounds[2].observations.some(o => o.via === "chat" && o.ok && o.calls === 1),
      "preserve the inherited speech assertions without rejecting the extra approved action");
    const change = await d.rpc("creation.revise", { goofId: base.goofId, message: "Change only the chat line to BRAVO!" });
    const updated = await conversation(d).settled(change.id);
    assertEqual(updated.contract.items.map(i => [i.example.input.kind, i.example.input.value, i.example.effect.value]),
      [["button", "Goal", "GOAL!"], ["chat", "!goal", "BRAVO!"]], "a partial edit inherits the named rule's input, not its neighbor's");
    const revision = await deliver(d, updated);
    assert(revision.rounds.length === 2 && revision.rounds[0].failures.some(f => f.includes("item-2 via chat")) &&
      revision.rounds[1].observations.some(o => o.item === "item-2" && o.via === "chat" && o.calls === 1 && o.ok),
      "the changed chat line needs its own observation even with a passing frozen button: " + JSON.stringify(revision.rounds));
  } finally { await d.close(); }
}

export default async function run() {
  await checkInheritedAccess();
  await checkMixedRevision();
  await checkEventFamilies();
  await checkStopDeadline();
  await checkDelayedInput();
  await checkPollRequest();
  await checkRepeatedEffect();
  await checkScopedAccess();
  await checkRecording();
  await checkBrowserEvidence();
  await checkPrivateControls();
  await checkLocalDisplay();
  await checkChatArgument();
  await checkLiteralChat();
  await checkMixedPanel();
  const profile = tempDir("goofs-observed-");
  const chatCall = call.replace("GOAL!", "NICE!");
  const env = writeScripts(profile, {
    conversation: answers,
  }, [...roll,
    submit(write("logic.test.ts", "export const scenarios = [];"), logic(chatCall, command.replace("event.message.body === \"!nice\"", `event.message.body.startsWith("!nice")`))),
    submit(logic(chatCall, command.replace("message.body", "message.body.trim()"))),
    submit(logic(chatCall, "(" + command + ") || (" + button + ")")),
    submit(logic(chatCall, command), write("controls.ts", "export const controls = [];"),
      write("panel.tsx", panel().content.replace(/<ui.button[^>]+\/>/, ""))),
  ]);
  let d = await startDesktop({ profile, env });
  try {
    let c = conversation(d);
    const ready = await c.feedback(await c.feedback(await c.start(goal.description), goal.voice), goal.signal);
    const delivered = await deliver(d, ready);
    await checkSpeechDelivery(d, delivered);
    const { completed, rounds } = delivered;
    assert(completed.goofId === id && rounds.length === roll.length, "each seeded fault rejected once: " + JSON.stringify(rounds.map(r => r.failures)));
    for (const [index, fault] of faults.entries()) {
      const r = rounds[index];
      assert(!r.ok && r.digestMatches && r.failures.some(f => f.includes(fault)),
        "expected the independent check to catch " + fault + ": " + JSON.stringify(r));
    }
    const proof = rounds.at(-1).observations;
    assertEqual(proof.map(r => [r.via, r.ok, r.calls, r.denied]),
      [["control", true, 3, 0], ["panel", true, 3, 0], ["denied", true, 0, 1]],
      "three simulated presses through the handler and the actual panel, plus a denied attempt");
    const goofId = completed.goofId;
    const revise = async message => c.settled((await d.rpc("creation.revise", {goofId, message})).id);
    const question = await revise("Can chat trigger this?");
    assert(question.stage === "answered", "an installed-goof question does not create an edit");
    const proposed = await revise("Instead, say NICE! once when chat types !nice. Retire the button.");
    const revision = await deliver(d, proposed);
    await checkSpeechDelivery(d, revision);
    assert(revision.rounds.length === 4 && revision.rounds.slice(0, 2).every(r => r.failures.some(f => f.includes("unrelated chat"))) &&
      revision.rounds[2].failures.some(f => f.includes("unrelated button")),
      "reject prefix and whitespace matches and an active retired trigger: " + JSON.stringify(revision.rounds.map(r => r.failures)));
    assertEqual(revision.rounds.at(-1).observations.map(r => [r.via, r.calls, r.denied]), [["chat", 3, 0], ["denied", 0, 1]], "the changed trigger replaces the button proof");
    await d.close({keepProfile: true});
    d = await startDesktop({profile, env: writeScripts(profile, {conversation: answers.slice(-1)})});
    c = conversation(d);
    const installed = await d.rpc("runner.scenario", {goofId});
    assert(installed.ok && installed.results[0].calls[0].args.text === "NICE!", "the final tested goof survives restart");
    await checkSpeechAssertions(d, goofId);
    await checkPracticeAndPackage(d, goofId);
    const stale = await revise("Same thing but say OK!");
    assert(stale.stage === "awaiting_contract" && stale.baseTree, "revision review pins the base");
    const file = join(profile,"workspace","goofs",goofId,"logic.ts");
    appendFileSync(file, "\n");
    await expectRpcError(c.approve(stale), "conflict");
    assert(readFileSync(file, "utf8").includes("NICE!"), "a stale review cannot replace local edits");
  } finally { await d.close(); }
}
