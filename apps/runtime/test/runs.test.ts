import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import {
  createDb, goofDefinitions, goofDefinitionVersions, goofInstances, goofUsageEvents, type Db,
} from "@goofs/db";
import type { BuildInput, BuildResult, Harness, SessionInput, TurnResult } from "@goofs/harness";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import type { ChatTurn, RunEvent, RunJob, Usage } from "@goofs/types";
import { env } from "../src/env";
import { RunJobs } from "../src/generation/jobs";
import { createHttpServer } from "../src/http-server";
import { readBundle } from "./harness";

/** The generation routes against a stub harness: what the platform does with what the harness returns. */

const STREAMER = "runs-streamer";
const DESCRIPTION = "a bingo board chat can fill in";
const USAGE: Usage = { provider: "fake", model: "fake-1", inputTokens: 10, outputTokens: 20 };
const SENTENCES = [
  { text: "a square can be marked and unmarked from the panel", outward: false },
  { text: "the streamer can write the squares", outward: false },
];
const APPROVED = SENTENCES.map((sentence) => ({ ...sentence, edited: false }));
const headers = { authorization: `Bearer ${env.internalApiToken}`, "content-type": "application/json" };

let dir: string;
let db: Db;
let server: Server;
let base: string;
let files: GoofBundleFiles;

/** What the stub harness answers next, and what the chat session was opened with. */
const script: {
  build?: (input: BuildInput) => Promise<BuildResult>;
  turn?: TurnResult;
  opened?: SessionInput;
  iconThrows?: boolean;
} = {};

const stub: Harness = {
  async build(input) {
    input.emit({ kind: "stage", stage: "triage", status: "ok", usage: USAGE });
    return script.build!(input);
  },
  open: (input) => ({
    ...(script.opened = input),
    say: async (text) => {
      input.emit({ kind: "message", role: "streamer", text });
      input.emit({ kind: "message", role: "model", text: "Done." });
      return script.turn!;
    },
    files: () => input.files,
  }),
  changelog: async () => ({ lines: ["The squares are pink now."], usage: USAGE }),
  icon: async (input) => {
    if (script.iconThrows === true) throw new Error("the stock is down");
    input.emit({ kind: "stage", stage: "icon", status: "ok", usage: USAGE });
    return {
      idea: "a mark",
      keywords: ["mark"],
      svg: "<svg/>",
      alt: "an icon",
      plan: { parts: [] },
      usage: USAGE,
    };
  },
};

async function post(path: string, body: unknown): Promise<RunJob> {
  const res = await fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const json = (await res.json()) as { job: RunJob; error?: string };
  assert.equal(res.status, 200, json.error);
  return json.job;
}

/** Polls `GET /goofs/jobs/:id` until the job has finished, whatever it finished as. */
async function settled(jobId: string): Promise<{ job: RunJob; events: RunEvent[] }> {
  for (let attempt = 0; attempt < 600; attempt++) {
    const res = await fetch(`${base}/goofs/jobs/${jobId}?streamerId=${STREAMER}`, { headers });
    const result = (await res.json()) as { job: RunJob; events: RunEvent[] };
    if (result.job.finishedAt !== undefined) return result;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`job ${jobId} never settled`);
}

const built = (): BuildResult => ({
  outcome: "built",
  files,
  name: "Bingo Board",
  summary: "A board the streamer writes and marks.",
  caveats: ["It does not shout when a square is marked."],
  scenarios: SENTENCES,
  usage: USAGE,
});

/** A stored goof, built through the route a streamer uses. */
async function builtJob(): Promise<RunJob> {
  script.build = async () => built();
  const job = await post("/goofs", { streamerId: STREAMER, description: DESCRIPTION, scenarios: APPROVED });
  return (await settled(job.id)).job;
}

async function turn(instanceId: string, text: string): Promise<RunJob> {
  return (await settled((await post(`/instances/${instanceId}/chat`, { text })).id)).job;
}

const versionsOf = (definitionId: string) =>
  db.select().from(goofDefinitionVersions).where(eq(goofDefinitionVersions.definitionId, definitionId)).all();
const instanceOf = (instanceId: string) =>
  db.select().from(goofInstances).where(eq(goofInstances.id, instanceId)).all()[0];

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-runs-"));
  db = createDb(join(dir, "test.db"));
  files = await readBundle("bingo");
  // The routes under test resolve a job and nothing else.
  const app = createHttpServer({
    db, manager: {} as never, simulated: {} as never,
    runs: new RunJobs({
      db,
      cacheRoot: join(dir, "goof-cache"),
      harness: stub,
      // The stub harness draws the mark itself, so the stock and palette are never reached.
      icon: {
        stock: { search: () => [], glyph: async () => ({ paths: [], box: 24 }) },
        palette: { green: "#8fd274", accent: "#f88123", ink: "#0d1408" },
      },
    }),
  });
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("a build", () => {
  test("stores the mark the icon stage drew on the definition", async () => {
    const { definitionId } = (await builtJob()).result!;
    const row = db
      .select({ iconSvg: goofDefinitions.iconSvg, iconAlt: goofDefinitions.iconAlt })
      .from(goofDefinitions)
      .where(eq(goofDefinitions.id, definitionId))
      .all()[0];
    assert.equal(row.iconSvg, "<svg/>");
    assert.equal(row.iconAlt, "an icon");
  });

  test("a failed icon draw leaves no mark and still finishes the build", async () => {
    script.build = async () => built();
    script.iconThrows = true;
    try {
      const job = await post("/goofs", {
        streamerId: STREAMER,
        description: DESCRIPTION,
        scenarios: APPROVED,
      });
      const { job: done } = await settled(job.id);
      assert.equal(done.status, "done");
      const row = db
        .select({ iconSvg: goofDefinitions.iconSvg })
        .from(goofDefinitions)
        .where(eq(goofDefinitions.id, done.result!.definitionId))
        .all()[0];
      assert.equal(row.iconSvg, null);
    } finally {
      script.iconThrows = false;
    }
  });

  test("with no sentences stops for the streamer to approve them", async () => {
    script.build = async () => ({ outcome: "scenarios", scenarios: SENTENCES });

    const job = await post("/goofs", { streamerId: STREAMER, description: DESCRIPTION });
    const { job: drafted, events } = await settled(job.id);

    assert.equal(drafted.status, "scenarios");
    assert.deepEqual(drafted.scenarios, SENTENCES);
    assert.deepEqual(events.map((event) => event.kind), ["stage"], "the poll carries the run's events");
  });

  test("that triage blocks, then is overridden, stores version 1 and installs the instance", async () => {
    const report = { outcome: "cannot_build", reason: "No viewer count.", missing: "stats", overridable: true } as const;
    script.build = async () => ({ outcome: "blocked", report });
    const blocked = await post("/goofs", { streamerId: STREAMER, description: "show the viewer count" });
    const first = await settled(blocked.id);
    assert.equal(first.job.status, "blocked");
    assert.equal(first.job.triage?.overridable, true);

    let input: BuildInput | undefined;
    script.build = async (given) => {
      input = given;
      return built();
    };
    const again = await post("/goofs", {
      streamerId: STREAMER,
      description: "show the viewer count",
      override: true,
      scenarios: APPROVED,
    });
    const { job: done, events } = await settled(again.id);
    const { definitionId, instanceId } = done.result!;

    assert.equal(input?.override, true, "the harness is told the gate is skipped");
    assert.deepEqual(input?.scenarios, APPROVED, "the approved sentences reach it as submitted");
    assert.equal(done.status, "done");
    assert.equal(done.overridden, true);
    assert.equal(done.result?.name, "Bingo Board");
    assert.equal(done.result?.summary, "A board the streamer writes and marks.");
    assert.deepEqual(done.caveats, ["It does not shout when a square is marked."]);
    assert.deepEqual(versionsOf(definitionId).map((version) => version.version), [1]);
    assert.equal(instanceOf(instanceId!).pinnedVersion, 1);
    assert.ok(
      events.some((event) => event.kind === "stage" && event.stage === "icon" && event.status === "ok"),
      "the icon stage is in the run log"
    );
    const spend = db.select().from(goofUsageEvents).where(eq(goofUsageEvents.runId, again.id)).all();
    assert.deepEqual(spend.map((row) => [row.kind, row.inputTokens, row.outputTokens]), [
      ["llm", 10, 20],
      ["llm", 10, 20],
    ]);
    const stranger = await fetch(`${base}/goofs/jobs/${again.id}?streamerId=someone-else`, { headers });
    assert.equal(stranger.status, 404, "another streamer holding the id learns nothing");
  });
});

describe("a chat turn", () => {
  test("that changes files writes version 2 and leaves the instance pinned", async () => {
    const { definitionId, instanceId } = (await builtJob()).result!;
    const pink = { ...files, "logic.ts": `${files["logic.ts"]}\n// pink squares\n` };
    const added = [...SENTENCES, { text: "the squares are pink", outward: false }];
    script.turn = { outcome: "ok", changed: true, files: pink, scenarios: added, reply: "Made them pink.", usage: USAGE };

    const done = await turn(instanceId!, "make the squares pink");

    assert.equal(done.status, "done");
    assert.equal(done.result?.version, 2);
    assert.deepEqual(done.result?.changelog, ["The squares are pink now."]);
    assert.equal(instanceOf(instanceId!).pinnedVersion, 1, "a live stream does not change under the streamer");
    const version = versionsOf(definitionId).find((row) => row.version === 2)!;
    assert.deepEqual([version.parentVersion, version.changelog], [1, ["The squares are pink now."]]);
    const [definition] = db.select().from(goofDefinitions).where(eq(goofDefinitions.id, definitionId)).all();
    assert.deepEqual(definition.scenarios?.at(-1), added.at(-1));

    const res = await fetch(`${base}/instances/${instanceId}/chat`, { headers });
    const { messages } = (await res.json()) as { messages: ChatTurn[] };
    assert.deepEqual(messages.map((message) => [message.role, message.text]), [
      ["streamer", "make the squares pink"],
      ["model", "Done."],
    ]);
  });

  test("that changes nothing stores no version", async () => {
    const { definitionId, instanceId } = (await builtJob()).result!;
    script.turn = { outcome: "ok", changed: false, files, scenarios: SENTENCES, reply: "It already does.", usage: USAGE };

    const done = await turn(instanceId!, "does it mark squares?");

    assert.equal(done.status, "done");
    assert.equal(done.result, undefined);
    assert.equal(versionsOf(definitionId).length, 1);
  });

  test("the gate refuses carries the reason, what is missing and whether it is overridable", async () => {
    const { instanceId } = (await builtJob()).result!;
    script.turn = {
      outcome: "refused",
      reason: "That needs the platform to read your webcam.",
      overridable: true,
      missing: "webcam",
      usage: USAGE,
    };

    const refused = await turn(instanceId!, "wobble my webcam");

    assert.equal(refused.status, "blocked");
    assert.equal(refused.triage?.reason, "That needs the platform to read your webcam.");
    assert.equal(refused.triage?.overridable, true);
    assert.equal(refused.triage?.missing, "webcam", "what the platform cannot do reaches the screen");

    // A refusal that names nothing missing leaves the triage without one.
    script.turn = { outcome: "refused", reason: "Not something to do.", overridable: true, usage: USAGE };
    const plain = await turn(instanceId!, "do that instead");
    assert.equal(plain.status, "blocked");
    assert.equal(plain.triage?.reason, "Not something to do.");
    assert.equal(plain.triage?.missing, undefined, "no missing capability is invented");
  });

  test("that fails carries the problems and the sentence in the way, or says it is stuck", async () => {
    const { instanceId } = (await builtJob()).result!;
    const problems = [{ file: "logic.test.ts", line: 0, message: `${SENTENCES[0].text}: expected 1 to equal 2` }];
    const failing = [SENTENCES[0].text];
    script.turn = { outcome: "failed", files, problems, stuck: false, failingScenarios: failing, reply: "", usage: USAGE };

    const failed = await turn(instanceId!, "mark them all");

    assert.equal(failed.status, "failed");
    assert.deepEqual(failed.problems, problems);
    assert.equal(failed.stuck, false);
    assert.deepEqual(failed.failingScenarios, failing);

    script.turn = { outcome: "failed", files, problems, stuck: true, failingScenarios: failing, reply: "", usage: USAGE };
    const stuck = await turn(instanceId!, "mark them all");

    assert.equal(stuck.stuck, true);
    assert.deepEqual(stuck.failingScenarios, [], "a stuck run names no sentence to reword");
    assert.match(stuck.error ?? "", /our side/);
  });

  test("an overridable refusal can be answered with \"do it anyway\", and nothing else can", async () => {
    const { instanceId } = (await builtJob()).result!;
    const ask = { method: "POST", headers, body: JSON.stringify({ text: "wobble my webcam", override: true }) };

    // Nothing has been refused on this instance, so an override is not the streamer's to give.
    assert.equal((await fetch(`${base}/instances/${instanceId}/chat`, ask)).status, 409);

    script.turn = { outcome: "refused", reason: "That needs the platform to read your webcam.", overridable: true, usage: USAGE };
    assert.equal((await turn(instanceId!, "wobble my webcam")).status, "blocked");

    script.turn = { outcome: "ok", changed: false, files, scenarios: SENTENCES, reply: "Done.", usage: USAGE };
    const job = await post(`/instances/${instanceId}/chat`, { text: "wobble my webcam", override: true });
    const done = (await settled(job.id)).job;

    assert.equal(done.status, "done");
    assert.equal(done.overridden, true);
    assert.equal(script.opened?.override, true, "the harness is told the refusal is overridden");
  });
});

describe("a cancelled job", () => {
  test("ends cancelled, not failed", async () => {
    script.build = (input) =>
      new Promise((_resolve, reject) => {
        input.signal.addEventListener("abort", () => reject(new Error("aborted")));
      });

    const job = await post("/goofs", { streamerId: STREAMER, description: DESCRIPTION });
    const res = await fetch(`${base}/goofs/jobs/${job.id}?streamerId=${STREAMER}`, { method: "DELETE", headers });
    assert.equal(res.status, 200);
    assert.equal((await settled(job.id)).job.status, "cancelled");
  });
});
