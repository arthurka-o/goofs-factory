import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChatTurn, RunEvent, RunJob, RunStatus, Scenario, StageName, SubmittedScenario } from "@goofs/types";
import * as React from "react";

/**
 * `@/lib/env` reads env at module scope, so set `process.env` before importing.
 * Under `--conditions=react-server`, `text()` walks the tree in-process; `render()` spawns Node.
 */

const dir = await mkdtemp(join(tmpdir(), "goofs-web-run-"));
process.env.DATABASE_PATH = join(dir, "test.db");
process.env.RUNTIME_PUBLIC_URL = "http://runtime.test";
process.env.INTERNAL_API_TOKEN = "internal-token";
// The app's tsconfig keeps `jsx: preserve` for Next, which tsx compiles to `React.createElement`.
(globalThis as { React?: unknown }).React = React;

const { goofDefinitions, goofInstances, sessions, streamers } = await import("@goofs/db");
const { db } = await import("@/lib/db");
const goofs = await import("@/app/api/goofs/route");
const jobRoute = await import("@/app/api/goofs/[jobId]/route");
const chatRoute = await import("@/app/api/instances/[id]/chat/route");
const { RunView } = await import("@/app/_home/RunView");

const INSTANCE = "inst-under-test";
const COOKIE = "gf_session=run-session";
const DESCRIPTION = "a spotlight that picks a viewer every minute";

const DRAFT: Scenario[] = [
  { text: "Every minute it picks one viewer from chat.", outward: false },
  { text: "It announces the pick in your channel.", outward: true },
];
/** The streamer reworded the second sentence, so the second triage pass judges that one. */
const APPROVED: SubmittedScenario[] = [
  { ...DRAFT[0]!, edited: false },
  { text: "It announces the pick in chat, as you.", outward: true, edited: true },
];

const job = (over: Partial<RunJob>): RunJob => ({
  id: "job-1",
  kind: "build",
  status: "running",
  startedAt: 0,
  description: DESCRIPTION,
  picked: ["twitch"],
  ...over,
});

const stage = (name: StageName, status: RunStatus, latencyMs?: number): RunEvent => ({
  kind: "stage",
  stage: name,
  status,
  ...(latencyMs === undefined
    ? {}
    : { usage: { provider: "test", model: "test", inputTokens: 10, outputTokens: 20, latencyMs } }),
});

/** Answers each call the runtime would get with the next scripted reply, and records the call. */
function fakeRuntime(replies: unknown[]): { path: string; body: Record<string, unknown> | null }[] {
  const asked: { path: string; body: Record<string, unknown> | null }[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    asked.push({
      path: String(url).replace("http://runtime.test", ""),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    return new Response(JSON.stringify(replies[asked.length - 1]), { status: 200 });
  }) as unknown as typeof fetch;
  return asked;
}

/** One call the way the browser makes it: the real route handler, with the signed-in cookie. */
async function call(
  handler: (req: never, ctx: never) => Promise<Response>,
  method: string,
  path: string,
  body?: unknown,
  params: Record<string, string> = {}
) {
  const req = new Request(`http://web.test${path}`, {
    method,
    headers: { cookie: COOKIE, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const res = await handler(req as never, { params: Promise.resolve(params) } as never);
  return (await res.json()) as { ok: boolean; job?: RunJob; events?: RunEvent[]; messages?: ChatTurn[] };
}

const start = (body: unknown) => call(goofs.POST, "POST", "/api/goofs", body);
const poll = (jobId: string) => call(jobRoute.GET, "GET", `/api/goofs/${jobId}`, undefined, { jobId });
const say = (body: unknown) => call(chatRoute.POST, "POST", `/api/instances/${INSTANCE}/chat`, body, { id: INSTANCE });
const history = () => call(chatRoute.GET, "GET", `/api/instances/${INSTANCE}/chat`, undefined, { id: INSTANCE });

/** What a hook-free component tells the streamer, read without a renderer. */
function text(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  const element = node as { type: unknown; props?: Record<string, unknown> };
  const inner =
    typeof element.type === "function"
      ? text((element.type as (props: unknown) => unknown)(element.props))
      : text(element.props?.children);
  // Elements are separated, inline text is not: "…and {n} more." has to read as one sentence.
  return ` ${inner} `;
}

/** Markup from a stateful component, rendered in a child process that has client React. */
function render(module: string, name: string, props: unknown): string {
  return execFileSync(process.execPath, ["--import", "tsx", "test/render.tsx"], {
    input: JSON.stringify({ module: new URL(module, import.meta.url).href, name, props }),
    encoding: "utf8",
    cwd: fileURLToPath(new URL("..", import.meta.url)),
  });
}

const realFetch = globalThis.fetch;

before(() => {
  db.insert(streamers).values({ id: "streamer-1" }).run();
  db.insert(sessions)
    .values({ id: "run-session", streamerId: "streamer-1", expiresAt: new Date(Date.now() + 60_000).toISOString() })
    .run();
  db.insert(goofDefinitions)
    .values({ id: "def-1", name: "Under test", picked: ["twitch"] })
    .run();
  db.insert(goofInstances)
    .values({ id: INSTANCE, streamerId: "streamer-1", goofDefinitionId: "def-1", pinnedVersion: 1, overlayToken: "overlay-token" })
    .run();
});

after(async () => {
  globalThis.fetch = realFetch;
  await rm(dir, { recursive: true, force: true });
});

test("a job that stops at scenarios is approved, and the approval is what gets built", async () => {
  const asked = fakeRuntime([
    { ok: true, job: job({ status: "scenarios", scenarios: DRAFT }) },
    {
      ok: true,
      job: job({ status: "scenarios", scenarios: DRAFT, scenarioProblems: [{ index: 1, reason: "We cannot post as you.", missing: "chat:send" }] }),
      events: [stage("triage", "ok", 900), stage("scenarios", "ok", 2400)],
    },
    { ok: true, job: job({ id: "job-2" }) },
  ]);

  const started = await start({ description: DESCRIPTION, picked: ["twitch"] });
  assert.deepEqual(asked[0]?.body?.scenarios, [], "the first call carries no sentences, which asks for a draft");
  assert.deepEqual(asked[0]?.body?.picked, ["twitch"], "the pick rides the request as picked");

  const review = await poll(started.job!.id);
  assert.match(text(RunView({ job: review.job!, events: review.events! })), /Check this before we build it/);

  // The review screen the streamer reads: the second pass's verdict on the sentence it is about.
  const screen = render("../src/app/_home/ScenarioDraft.tsx", "ScenarioDraft", {
    rows: review.job!.scenarios!.map((scenario) => ({ ...scenario, edited: false })),
    problems: review.job!.scenarioProblems,
  });
  const [first, second] = screen.split("</li>");
  assert.doesNotMatch(first!, /We cannot post as you/);
  assert.match(second!, /is-parked/);
  assert.match(second!, /We cannot post as you\. — chat:send/);

  await start({ description: DESCRIPTION, picked: ["twitch"], scenarios: APPROVED });
  assert.deepEqual(asked[2]?.body?.scenarios, APPROVED);
});

test("a blocked job can be overridden only when triage says so", async () => {
  const cannot = job({
    status: "blocked",
    triage: { outcome: "cannot_build", reason: "We cannot hear what viewers say.", missing: "speech recognition", overridable: true },
  });
  const asked = fakeRuntime([
    { ok: true, job: cannot },
    { ok: true, job: cannot, events: [stage("triage", "refused")] },
    { ok: true, job: job({ id: "job-2" }) },
  ]);

  const started = await start({ description: DESCRIPTION, picked: ["twitch"] });
  const blocked = await poll(started.job!.id);
  const screen = text(RunView({ job: blocked.job!, events: blocked.events!, onOverride: () => {} }));
  assert.match(screen, /We can't build this yet/);
  assert.match(screen, /speech recognition/);
  assert.match(screen, /Build it anyway/);

  await start({ description: DESCRIPTION, picked: ["twitch"], override: true });
  assert.equal(asked[2]?.body?.override, true);

  // An override the streamer controls is not a policy, so a refusal on policy has none.
  const willNot = text(
    RunView({
      job: { ...cannot, triage: { outcome: "will_not_build", reason: "That is not something we will build.", overridable: false } },
      events: [],
      onOverride: () => {},
    })
  );
  assert.match(willNot, /We won't build this one/);
  assert.doesNotMatch(willNot, /Build it anyway/);
});

test("a completed build says what it is, what it does not do, where to go — and its log, in order", async () => {
  const events: RunEvent[] = [
    stage("triage", "ok", 900),
    { kind: "tool", turn: 0, name: "lookup", phase: "call", args: { names: ["chat.onMessage"] } },
    { kind: "tool", turn: 0, name: "lookup", phase: "result", ok: true, result: "found", ms: 120 },
    { kind: "problems", source: "tests", problems: [{ file: "logic.test.ts", line: 0, message: "Rerolling before anyone has joined does nothing" }] },
    { kind: "retry", stage: "bundle", reason: "the answer was not valid JSON" },
    { kind: "error", stage: "bundle", message: "the model returned nothing usable", text: "" },
    { kind: "turn", turn: 2, status: "started" },
    { kind: "tool", turn: 2, name: "edit_file", phase: "result", ok: false, error: "no unique match for that text", ms: 30 },
    stage("bundle", "ok", 31_000),
  ];
  fakeRuntime([
    {
      ok: true,
      job: job({
        status: "done",
        caveats: ["It cannot tell who is a subscriber."],
        result: { definitionId: "def-1", instanceId: INSTANCE, name: "Spotlight", summary: "Picks one viewer from chat every minute." },
      }),
      events,
    },
  ]);

  const settled = await poll("job-1");
  const screen = text(RunView({ job: settled.job!, events: settled.events! }));
  assert.match(screen, /Built — Spotlight/);
  assert.match(screen, /Picks one viewer from chat every minute/);
  assert.match(screen, /It cannot tell who is a subscriber/);
  assert.match(screen, /Open in panel/);

  // Nothing infers what happened: the rows are the events, in the order the runtime wrote them.
  const order = [...screen.matchAll(/Checked we can build it|lookup|What its tests said|asked again|nothing usable|Fixing it \(round 2\)|edit_file/g)].map((m) => m[0]);
  assert.deepEqual(order, [
    "Checked we can build it",
    "lookup",
    "lookup",
    "What its tests said",
    "asked again",
    "nothing usable",
    "Fixing it (round 2)",
    "edit_file",
  ]);
  assert.ok(screen.lastIndexOf("Wrote the bundle") > screen.indexOf("edit_file"), "and the bundle stage lands last");
  assert.match(screen, /chat\.onMessage/, "a call names what it read");
  assert.match(screen, /no unique match for that text/, "a failed call says why");
});

test("a failed run points at the sentence to reword; a stuck one says rewording will not help", async () => {
  const problems = Array.from({ length: 10 }, (_, index) => ({ file: "logic.test.ts", line: index + 1, message: `problem ${index + 1}` }));
  const failed = job({ status: "failed", scenarios: DRAFT, problems, failingScenarios: [DRAFT[1]!.text] });
  fakeRuntime([{ ok: true, job: failed, events: [] }]);

  const settled = await poll("job-1");
  const screen = text(RunView({ job: settled.job!, events: settled.events!, onRework: () => {} }));
  assert.match(screen, /It couldn’t get this right/);
  assert.match(screen, /It announces the pick in your channel\./);
  assert.match(screen, /Reword and try again/);
  // Six problems, not ten: the job carries the whole list, the streamer reads six.
  assert.equal(screen.match(/problem \d+/g)?.length, 6);
  assert.match(screen, /…and 4 more/);

  const stuck = text(RunView({ job: { ...failed, failingScenarios: [] }, events: [] }));
  assert.doesNotMatch(stuck, /Reword and try again/);
  assert.match(stuck, /rewording will not help/);
});

test("a chat turn that writes a version says so, with its changelog", async () => {
  const turn = job({
    id: "job-chat",
    kind: "chat",
    instanceId: INSTANCE,
    status: "done",
    result: { definitionId: "def-1", version: 4, changelog: ["The winner's name is twice as big."] },
  });
  const asked = fakeRuntime([
    { ok: true, job: { ...turn, status: "running" } },
    { ok: true, job: turn, events: [stage("changelog", "ok", 700)] },
    {
      ok: true,
      messages: [
        { role: "streamer", text: "make the name bigger", at: 1 },
        { role: "model", text: "Done — the winner's name is twice as big.", at: 2 },
      ],
    },
  ]);

  const sent = await say({ text: "make the name bigger" });
  assert.equal(asked[0]?.path, `/instances/${INSTANCE}/chat`);
  assert.deepEqual(asked[0]?.body, { text: "make the name bigger", override: false });

  const settled = await poll(sent.job!.id);
  const screen = text(RunView({ job: settled.job!, events: settled.events! }));
  assert.match(screen, /Version 4 is ready/);
  assert.match(screen, /twice as big/);

  const chat = await history();
  assert.deepEqual(chat.messages?.map((message) => message.role), ["streamer", "model"]);

  // A turn that only answered is not a version, and must not read like one.
  const answered = text(RunView({ job: { ...turn, result: { definitionId: "def-1" } }, events: [] }));
  assert.match(answered, /Answered — nothing changed/);
});

test("the composer is a hero: one named submit, the integrations list, and the seeded starting points", () => {
  const screen = render("../src/app/_home/MakeGoof.tsx", "MakeGoof", {
    context: {
      provider: { name: "test", model: "test", real: true },
      examples: [
        { name: "Viewer Spotlight", description: "A randomly chosen viewer gets their picture on stream." },
        { name: "Bingo Board", description: "A bingo board the streamer writes themselves." },
      ],
    },
  });

  assert.match(screen, /class="goof-hero"/);
  assert.match(screen, /goof-hero__title/);
  assert.match(screen, /goof-hero__subtitle/);
  assert.match(screen, /Describe the overlay you want on stream/);

  // The heading is a question, and not the sidebar CTA's own words.
  assert.match(screen, /What would you like on your channel\?/);
  assert.doesNotMatch(screen, /Make a goof/);

  // One submit, named for what it does, and off while the box is empty.
  assert.equal(screen.match(/goof-hero__submit/g)?.length, 1);
  assert.match(screen, /aria-label="Build it"/);
  assert.match(screen, /disabled/);

  // The field's placeholder shows the shape of a description, and is not a seeded example.
  assert.match(screen, /placeholder="What viewers type/);
  assert.doesNotMatch(screen, /placeholder="A randomly chosen viewer/);

  // The integrations are on the tray: the always-on groups, and the drivers a goof can pick.
  assert.match(screen, /Available integrations/);
  assert.match(screen, /role="radiogroup"/);
  assert.match(screen, /name="picked"/);
  assert.match(screen, /checked/);
  assert.match(screen, /Twitch/);
  assert.match(screen, /Text to speech/);
  assert.match(screen, /Viewer pool/);
  assert.match(screen, /Included/);
  assert.doesNotMatch(screen, /Platform/);

  // The quick starts are the seeded examples, and there is one example affordance, not two.
  assert.match(screen, /Viewer Spotlight/);
  assert.match(screen, /Bingo Board/);
  assert.doesNotMatch(screen, /Try an example/);
  assert.doesNotMatch(screen, /newgoof/);

  // The quick starts are pills in a labelled group, not loose text.
  assert.match(screen, /class="goof-hero__starters"/);
  assert.match(screen, /aria-label="Start from an example"/);
  assert.equal(screen.match(/class="goof-hero__starter"/g)?.length, 2);

  // The one submit control is the form's submit, so Enter on it posts.
  assert.equal(screen.match(/type="submit"/g)?.length, 1);
});
