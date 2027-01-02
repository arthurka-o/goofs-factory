import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../lib/desktop.mjs";
import { sha256Hex, tempDir } from "../lib/util.mjs";
import { goal } from "./creation-brief.mjs";
import { scoreFixture } from "./creation-flow.mjs";
import { replayGoal } from "./creation-observations.mjs";
import { experiment, report } from "../../scripts/debug/bench/ledger.mjs";

const read = file => JSON.parse(readFileSync(file, "utf8"));
const save = (path, value) => writeFileSync(path, JSON.stringify(value));
const scenario = name => join(repoRoot, "scripts", "debug", "scenarios", name + ".json");

function cli(code, ...args) {
  const result = spawnSync(process.execPath, ["scripts/debug.mjs", "bench", ...args], {
    cwd: repoRoot, encoding: "utf8", timeout: 90000, env: { ...process.env, GOOFS_TEST_BYOK_KEY: "bench-canary" },
  });
  assert.equal(result.status, code, result.stderr + result.stdout);
  assert.doesNotMatch(result.stdout + result.stderr, /bench-canary|!hype|display a banner|Score Counter|count every chat|GOAL!/i);
  return JSON.parse(result.stdout || result.stderr);
}

async function interruptedRun(dir) {
  const suite = {
    version: 1, seed: 5, repeats: 2, arms: [{ id: "a" }, { id: "b" }],
    cases: [{ id: "test", input: { n: 1 }, expect: { n: 1 } }],
  };
  const environment = { mode: "scripted" };
  const seen = [];
  const run = (resume = false, before) => experiment(dir, suite, environment, trial => {
    assert.equal(trial.expect, undefined);
    assert.deepEqual(trial.input, { n: 1 });
    seen.push(trial.index);
    if (trial.index === 1) throw new Error("interrupted");
    if (trial.index === 3) return { facts: {}, blocked: "not_available", usage: [{}] };
    return { facts: trial.input, usage: [{ inputTokens: 10, cachedInputTokens: 7, outputTokens: 2 }] };
  }, { resume, before });
  await assert.rejects(run(), /interrupted/);
  const early = cli(2, "report", dir);
  assert.deepEqual(early.trials.map(t => t.status), ["pass", "interrupted", "unstarted", "unstarted"]);
  suite.seed++;
  await assert.rejects(run(true), /changed/);
  suite.seed--;
  const stopped = await run(true, trial => {
    assert.equal(trial.index, 2);
    assert.equal(trial.expect, undefined);
    return false;
  });
  assert.deepEqual(stopped.trials, early.trials);
  assert.deepEqual(seen, [0, 1]);
  const { trials, arms } = await run(true);
  assert.deepEqual(seen, [0, 1, 2, 3]);
  assert.deepEqual(trials.map(t => t.status), ["pass", "interrupted", "pass", "blocked"]);
  assert.equal(trials[0].seed, trials[1].seed);
  assert.notEqual(trials[0].seed, trials[2].seed);
  assert.equal(trials[0].armId, trials[3].armId);
  assert.equal(arms.reduce((n, a) => n + a.usage.knownFreshInputTokens, 0), 6);
  assert.equal(arms.reduce((n, a) => n + a.usage.missingUsageCalls, 0), 1);
  assert.ok(arms.every(a => a.assigned === 2 && !a.casesPassingEveryRepeat));
  assert.equal(arms[1].vsFirst.incomplete, 2);
  assert.equal(arms[1].byCase[0].interrupted + arms[1].byCase[0].blocked, 1);
  await assert.rejects(experiment(join(dir, "0", "nested"), suite, environment, () => assert.fail()), /separate bench/);
  assert.deepEqual(report(dir).trials, trials);
  rmSync(join(dir, "3"), { recursive: true });
  assert.equal((await run(true)).trials[3].status, "interrupted");
  assert.deepEqual(seen, [0, 1, 2, 3]);
  const result = join(dir, "0", "result.json");
  const receipt = read(result);
  save(join(dir, "2", "result.json"), receipt);
  assert.throws(() => report(dir), /wrong bench trial/);
  receipt.data.result.facts.n++;
  save(result, receipt);
  assert.throws(() => report(dir), /changed/);
}

function planningChoices(path) {
  const alternative = "Use a Goal button and text-to-speech to say GOAL!";
  const reason = "I can’t see the game screen.";
  const description = "Хочу, чтобы при голе звучало «Ура!»";
  const voice = { language: "ru", description, responses: [{ line: "Ура!", expectPrompt: ["Workbench language: Russian."] }] };
  const asked = { stage: "brainstorming", review: [{ text: description }, { text: "Как озвучить реплику?" }] };
  const suite = {
    version: 1, seed: 3, repeats: 1, arms: [{ id: "local" }], cases: [
      { id: "language", input: { ...voice, replies: [] }, expect: { ok: true, turns: [asked] } },
      {
        id: "changed-option", input: { ...voice, replies: [{ message: "Моя запись", choiceIndex: 0 }] },
        expect: { ok: true, turns: [asked, { approved: false }] },
      },
      {
        id: "alternative",
        input: { description: "Detect every goal from game pixels.", replies: [{ narrow: true }],
          responses: [{ limit: reason, omitted: "Automatic goal detection", alternative },
            { ...goal.plan, input: { ...goal.plan.input, quote: "Goal button" } }] },
        expect: { ok: true, turns: [
          { stage: "blocked", reason, alternative, plan: null },
          { stage: "awaiting_contract", approved: false, plan: { description: alternative } },
        ] },
      },
    ],
  };
  save(path("choices.json"), suite);
  const { trials } = cli(1, "run", path("choices.json"), "--out", path("choices"));
  const results = Object.fromEntries(trials.map(t => [t.caseId, t.status]));
  assert.deepEqual(results, { language: "pass", "changed-option": "fail", alternative: "pass" });
  const changed = trials.find(t => t.caseId === "changed-option");
  const facts = read(join(path("choices"), String(changed.index), "result.json")).data.result.facts;
  assert.equal(facts.turns.length, 1);
  assert.equal(facts.turns[0].review.at(-1).choices[1], "Моя запись");
}

function scriptedDelivery(path) {
  const { contract: { name, items }, tests, logic } = scoreFixture();
  const description = "Count every chat message in my private panel.";
  const input = { kind: "chat", value: "" };
  const approve = { name, revision: 1, description, platforms: ["twitch"], viewerOverlay: false, items: [
    { ...items[0], id: "item-1", status: "active", example: { input, effect: { kind: "panel" }, direct: false } },
  ] };
  const write = { tool: "write_file", path: "logic.ts", content: logic };
  const submit = edit => ({ tool_calls: [edit, { tool: "finish", summary: "Done", caveats: [] }] });
  const build = { approve, acceptance: [{ source: tests }],
    agent: [submit({ ...write, content: logic.replace("ctx.state.score + 1", "ctx.state.score + 2") }), submit(write)],
    steps: [0, 100, 200].map(atMs => ({ atMs, event: { type: "chat", message: { author: "sam", body: String(atMs) } } })),
  };
  const suite = {
    version: 1, seed: 42, repeats: 1, arms: [{ id: "offline" }], cases: [{
      id: "third-message",
      input: { description, responses: [{ name, items, viewerOverlay: false, input: { ...input, quote: "every chat message" } }], replies: [], build },
      expect: { ok: true, build: { approved: true, agentCalls: 2, acceptanceCalls: 1,
        rejected: 1, verification: [{ ok: false }, { ok: true, digestMatches: true, testsOk: true }],
        digest: sha256Hex(tests.trim()), delivered: true }, calls: [],
        steps: [1, 2, 3].map(score => ({ state: { score } })) },
    }],
  };
  const run = (code, dir) => {
    save(path("build.json"), suite);
    return cli(code, "run", path("build.json"), "--out", path(dir));
  };
  const first = run(0, "delivered");
  assert.deepEqual(cli(0, "replay", path("delivered"), "--out", path("rebuilt")).trials, first.trials);
  const facts = dir => read(join(path(dir), "0", "result.json")).data.result.facts;
  assert.equal(facts("delivered").build.treeSha256, facts("delivered").treeSha256);
  suite.arms[0].setup = { missing_field: true };
  assert.equal(run(2, "blocked").arms[0].blocked, 1);
  assert.deepEqual(facts("blocked").build, facts("delivered").build);
  assert.ok(!facts("blocked").steps);
  delete suite.arms[0].setup;
  // The verifier sees two messages. A broken third step must fail despite an authentic delivery.
  write.content = logic.replace("ctx.state.score + 1", "Math.min(2, ctx.state.score + 1)");
  assert.deepEqual(run(1, "capped").trials[0].mismatch, ["steps", "2", "state", "score"]);
  assert.equal(facts("capped").build.delivered, true);
  approve.viewerOverlay = true;
  run(1, "different-plan");
  assert.deepEqual(facts("different-plan").build, { approved: false });
  assert.ok(!facts("different-plan").steps);
}

function hostWrittenTests(path) {
  const { creation, agent } = replayGoal();
  const cardDescription = "Press “Goal” in Studio to say “GOAL!” once using text-to-speech.";
  const approve = { name: goal.plan.name, cardDescription, description: goal.description, platforms: ["twitch"],
    viewerOverlay: false, revision: 1, items: [{
      id: "item-1", status: "active", text: cardDescription + " Chat can’t trigger it.", outward: true,
      example: { input: { kind: "button", value: "Goal" }, effect: { kind: "speech", value: "GOAL!" }, direct: true },
    }] };
  const press = { type: "control", id: "goal", value: true };
  const input = {
    description: goal.description, replies: [{ message: goal.voice }, { message: goal.signal }],
    responses: [...creation.conversation.slice(0, 2), { input: goal.plan.input, viewerOverlay: false }],
    build: { approve, acceptance: [], agent, resolveButtons: true, steps: [
      { atMs: 10, event: { type: "chat", message: { author: "jay", body: "Goal!" } } },
      { atMs: 120, event: press }, { atMs: 500 }, { atMs: 890, event: press },
    ] },
  };
  const expect = { ok: true, build: { delivered: true, acceptanceCalls: 0 },
    calls: [120, 890].map(at_ms => ({ at_ms, binding: "tts.speak", args: { text: "GOAL!" } })),
    steps: [0, 1, 1, 2].map(callEnd => ({ callEnd })),
  };
  save(path("speech.json"), { version: 1, seed: 42, repeats: 1, arms: [{ id: "offline" }], cases: [{ id: "speech", input, expect }] });
  cli(0, "run", path("speech.json"), "--out", path("speech"));
}

export default async function run() {
  const tmp = tempDir("goofs-bench-");
  const path = name => join(tmp, name);
  try {
    await interruptedRun(path("ledger"));
    planningChoices(path);
    scriptedDelivery(path);
    hostWrittenTests(path);
    const mixed = read(scenario("bench"));
    mixed.cases.push(...read(scenario("bench-plan")).cases);
    save(path("mixed.json"), mixed);
    const first = cli(0, "run", path("mixed.json"), "--out", path("first"));
    assert.equal(first.arms[0].casesPassingEveryRepeat, 2);
    assert.deepEqual(first.arms[0].byCase.map(c => c.pass), [2, 2]);
    const planned = first.trials.find(t => t.caseId === "shorten-a-banner");
    const { turns } = read(join(path("first"), String(planned.index), "result.json")).data.result.facts;
    assert.equal(turns[0].plan.name, "Banner");
    assert.deepEqual(turns.map(t => t.attempts), [1, 1, 2]);
    assert.deepEqual(turns[2].corrections, ["reply"]);
    assert.equal(turns[2].review.at(-1).chosenDetail, "Hide it after two seconds.");
    assert.notEqual(turns[2].plan.items[0].text, turns[0].plan.items[0].text);
    assert.deepEqual(cli(0, "report", path("first")), first);
    assert.deepEqual(cli(0, "resume", path("first")), first);
    const stricter = structuredClone(mixed);
    stricter.cases[0].expect.steps[1].state.meter++;
    save(path("rescore.json"), stricter);
    const regrade = ["report", path("first"), "--rescore", path("rescore.json")];
    const revised = cli(1, ...regrade);
    assert.equal(revised.originalSuite, first.suite);
    assert.equal(revised.plan, first.plan);
    assert.equal(revised.arms[0].fail, 2);
    assert.deepEqual(revised.trials.map(t => t.evidence), first.trials.map(t => t.evidence));
    stricter.cases[0].input.steps[1].atMs++;
    save(path("rescore.json"), stricter);
    cli(1, ...regrade);
    assert.deepEqual(cli(0, "report", path("first")), first);
    const second = cli(0, "replay", path("first"), "--out", path("second"));
    assert.deepEqual(second.trials, first.trials);
    assert.deepEqual(second.replay.changed, []);
    assert.equal(second.replay.baselinePlan, first.plan);
    assert.equal(second.replay.bothPass, 4);
    cli(1, "run", path("mixed.json"), "--out", path("first"));
    cli(3, "run", path("mixed.json"), "--out", path("unsafe"), "--live");
    cli(3, "run", path("mixed.json"), "--out", path("unsafe"), "--api-key=bench-canary");
    assert.ok(!existsSync(path("unsafe")));

    const wheel = {
      version: 1, seed: 2, repeats: 2, arms: [{ id: "local", setup: { slices: ["A", "B", "C"] } }],
      cases: [{
        id: "configured-button",
        input: { goofId: "prize-wheel", resolveButtons: true, steps: [
          { atMs: 1, event: { type: "control", id: "spin", value: true } },
        ] },
        expect: { ok: true, steps: [{ state: { slices: ["A", "B", "C"] } }], calls: [] },
      }],
    };
    save(path("wheel.json"), wheel);
    const fixture = join(repoRoot, "e2e", "fixtures", "prize-wheel");
    const spins = cli(0, "run", path("wheel.json"), "--source", fixture, "--out", path("spins"));
    const same = cli(0, "replay", path("spins"), "--source", fixture, "--out", path("spins2"));
    assert.deepEqual(spins.trials, same.trials);
    wheel.repeats = 1;
    wheel.arms[0].setup.slices = ["Only one"];
    save(path("invalid.json"), wheel);
    const invalid = cli(2, "run", path("invalid.json"), "--source", fixture, "--out", path("invalid"));
    assert.equal(invalid.arms[0].blocked, 1);
    assert.equal(invalid.arms[0].pass, 0);

    const sub = { type: "custom", name: "twitch.subscription", payload: { id: "s1", userName: "alex" } };
    const activity = {
      version: 1, seed: 2, repeats: 1, arms: [{ id: "host" }], cases: [{
        id: "duplicate-notification",
        input: { goofId: "sub-goal-tracker", steps: [
          { atMs: 1, event: { type: "control", id: "goal", value: 1 } },
          { atMs: 2, event: sub }, { atMs: 3, event: sub },
        ] },
        expect: { ok: true, steps: [
          { callEnd: 0 }, { callStart: 0, afterClock: 0, callEnd: 1 }, { callStart: 1, state: { total: 1 } },
        ], calls: [{ binding: "audio.play" }] },
      }],
    };
    const notify = ["run", path("activity.json"), "--source"];
    save(path("activity.json"), activity);
    cli(0, ...notify, join(repoRoot, "e2e", "fixtures", "sub-goal-tracker"), "--out", path("activity"));
    sub.payload.unavailableInLive = true;
    save(path("activity.json"), activity);
    const invented = cli(1, ...notify, join(repoRoot, "e2e", "fixtures", "sub-goal-tracker"), "--out", path("invented"));
    assert.deepEqual(invented.trials[0].mismatch, ["ok"]);
    delete sub.payload.unavailableInLive;
    activity.cases[0].input = { goofId: "prize-wheel", steps: [{ atMs: 0, event: sub }] };
    activity.cases[0].expect = { ok: true, calls: [] };
    save(path("activity.json"), activity);
    const denied = cli(1, ...notify, fixture, "--out", path("denied"));
    assert.deepEqual(denied.trials[0].mismatch, ["ok"]);
    activity.cases[0].input.steps[0].event = { type: "timer", id: "fake" };
    save(path("activity.json"), activity);
    cli(1, ...notify, fixture, "--out", path("injected"));
    assert.ok(!existsSync(path("injected")));
    activity.cases[0].input.steps[0].event = { type: "chat", message: { author: "ash", body: "bench-canary", isMod: true } };
    save(path("activity.json"), activity);
    cli(1, ...notify, fixture, "--out", path("bad-badge"));
    assert.ok(!existsSync(path("bad-badge")));

    const source = path("source");
    cpSync(join(repoRoot, "e2e", "fixtures", "host-timers"), source, { recursive: true });
    const suite = {
      version: 1, seed: 8, repeats: 1, arms: [{ id: "local" }], cases: [{
        id: "deadline",
        input: { goofId: "host-timers", steps: [
          { atMs: 1, event: { type: "chat", message: { author: "sam", body: "once" } } },
          { atMs: 120 }, { atMs: 121 }, { atMs: 300 },
        ] },
        expect: { ok: true, calls: [], steps: [
          { state: { oneShotFired: 0 } }, { state: { oneShotFired: 0 } },
          { lastWakeup: 121, state: { oneShotFired: 1 } }, { state: { oneShotFired: 1 } },
        ] },
      }],
    };
    save(path("timer.json"), suite);
    const timer = ["run", path("timer.json"), "--source", source, "--out"];
    cli(1, ...timer, join(source, "results"));
    assert.ok(!existsSync(join(source, "results")));
    cli(0, ...timer, path("timer"));
    const epoch = structuredClone(suite);
    epoch.arms[0].clockOriginMs = 1_700_000_000_000;
    save(path("epoch.json"), epoch);
    cli(0, "run", path("epoch.json"), "--source", source, "--out", path("epoch"));
    const clock = read(join(path("epoch"), "0", "result.json")).data.result.facts;
    assert.equal(clock.steps[2].atMs, 121);
    assert.equal(clock.steps[2].state.lastTimerAt, epoch.arms[0].clockOriginMs + 121);
    assert.equal(clock.steps[2].lastWakeup, 121);
    const logic = join(source, "logic.ts");
    const original = readFileSync(logic, "utf8");
    writeFileSync(logic, original.replace("handleChat(ctx, state, event.message.body.trim());",
      '$& state.command = [event.message.isMod, event.message.isSubscriber].join("/");'));
    save(path("roles.json"), { ...suite, cases: [{
      id: "roles", input: { goofId: "host-timers", steps: [[], ["founder"], ["moderator"], ["broadcaster", "subscriber"]]
        .map((badges, atMs) => ({ atMs, event: { type: "chat", message: { author: "ash", body: "hi", badges } } })) },
      expect: { ok: true, steps: ["false/false", "false/true", "true/false", "true/true"].map(command => ({ state: { command } })) },
    }] });
    cli(0, "run", path("roles.json"), "--source", source, "--out", path("roles"));
    writeFileSync(logic, original.replace('schedule("once", 120)', 'schedule("once", 119)'));
    cli(1, "replay", path("timer"), "--source", source, "--out", path("drift"));
    assert.ok(!existsSync(path("drift")));
    const early = cli(1, ...timer, path("early"));
    assert.deepEqual(early.trials[0].mismatch, ["steps", "1", "state", "oneShotFired"]);
    assert.equal(cli(1, "report", path("early"), "--against", path("timer")).comparison.regressed, 1);
    const receipt = join(path("early"), "0", "result.json");
    writeFileSync(receipt, "{invalid 'bench-canary'");
    cli(1, "report", path("early"));
    rmSync(receipt);
    const incomplete = cli(2, "resume", path("early"), "--source", source);
    assert.equal(incomplete.arms[0].interrupted, 1);
    assert.ok(!existsSync(receipt));
    // Loop-local state appears global with one event loop, but resets on the next worker in Live.
    writeFileSync(logic, readFileSync(logic, "utf8")
      .replace("async run(ctx) {", "async run(ctx) { let count = 0;")
      .replace("handleChat(ctx, state, event.message.body.trim());", '$& if (event.message.body === "count") state.chatCount = ++count;'));
    const message = { type: "chat", message: { author: "sam", body: "count" } };
    save(path("workers.json"), {
      version: 1, seed: 8, repeats: 1, arms: [{ id: "scenario" }, { id: "parallel", liveWorkers: true }],
      cases: [{
        id: "shared-total",
        input: { goofId: "host-timers", steps: [{ atMs: 1, event: message }, { atMs: 2, event: message }] },
        expect: { ok: true, steps: [{ state: { chatCount: 1 } }, { state: { chatCount: 2 } }] },
      }],
    });
    const workers = cli(1, "run", path("workers.json"), "--source", source, "--out", path("workers"));
    assert.equal(workers.arms[0].pass, 1);
    assert.equal(workers.arms[1].fail, 1);
    assert.equal(workers.arms[1].vsFirst.regressed, 1);
    assert.deepEqual(workers.trials.find(t => t.armId === "parallel").mismatch, ["steps", "1", "state", "chatCount"]);
    assert.deepEqual(cli(1, "replay", path("workers"), "--source", source, "--out", path("again")).replay.changed, []);

    symlinkSync(path("mixed.json"), join(source, "link"));
    cli(1, ...timer, path("linked"));
    assert.ok(!existsSync(path("linked")));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
