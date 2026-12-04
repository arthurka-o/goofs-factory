import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { and, eq } from "drizzle-orm";
import {
  createDb,
  goofDefinitions,
  goofDefinitionVersions,
  goofInstances,
  goofUsageEvents,
  type Db,
} from "@goofs/db";
import type { BuildInput, BuildResult, Harness, TurnResult } from "@goofs/harness";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import type { ChatTurn, RunEvent, RunJob, Usage } from "@goofs/types";
import { env } from "../src/env";
import { RunJobs } from "../src/goof/jobs";
import { createHttpServer } from "../src/httpServer";
import { readBundle } from "./harness";

/**
 * The generation routes against a stub harness: what the platform does with what the harness
 * returns — the job, the event rows, the version, the pinning, the cancellation.
 */

const STREAMER = "runs-streamer";
const DESCRIPTION = "a bingo board chat can fill in";
const USAGE: Usage = { provider: "fake", model: "fake-1", inputTokens: 10, outputTokens: 20 };
const SENTENCES = [
  { text: "a square can be marked and unmarked from the panel", outward: false },
  { text: "the streamer can write the squares", outward: false },
];
const APPROVED = SENTENCES.map((sentence) => ({ ...sentence, edited: false }));

let dir: string;
let db: Db;
let server: Server;
let base: string;
let files: GoofBundleFiles;

/** What the stub harness answers next. Each test sets what it needs before it posts. */
const script: {
  build?: (input: BuildInput) => Promise<BuildResult>;
  turn?: TurnResult;
  changelog?: string[];
} = {};

const stub: Harness = {
  async build(input) {
    input.emit({ kind: "stage", stage: "triage", status: "ok", usage: USAGE });
    return script.build!(input);
  },
  open(input) {
    return {
      async say(text) {
        input.emit({ kind: "message", role: "streamer", text });
        input.emit({ kind: "message", role: "model", text: "Done." });
        return script.turn!;
      },
      files: () => input.files,
    };
  },
  async changelog() {
    return { lines: script.changelog ?? ["The squares are pink now."], usage: USAGE };
  },
};

const headers = {
  authorization: `Bearer ${env.internalApiToken}`,
  "content-type": "application/json",
};

async function post(path: string, body: unknown): Promise<RunJob> {
  const res = await fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const json = (await res.json()) as { job: RunJob; error?: string };
  assert.equal(res.status, 200, json.error);
  return json.job;
}

async function poll(jobId: string, streamerId = STREAMER) {
  const res = await fetch(`${base}/goofs/jobs/${jobId}?streamerId=${streamerId}`, { headers });
  return {
    status: res.status,
    ...((await res.json()) as { job: RunJob; events: RunEvent[] }),
  };
}

/** Polls until the job has finished, whatever it finished as. */
async function settled(jobId: string): Promise<{ job: RunJob; events: RunEvent[] }> {
  for (let attempt = 0; attempt < 600; attempt++) {
    const result = await poll(jobId);
    if (result.job.finishedAt !== undefined) return result;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`job ${jobId} never settled`);
}

function built(): BuildResult {
  return {
    outcome: "built",
    files,
    name: "Bingo Board",
    summary: "A board the streamer writes and marks.",
    caveats: ["It does not shout when a square is marked."],
    scenarios: SENTENCES,
    usage: USAGE,
  };
}

/** A stored goof, built through the route a streamer uses. */
async function builtJob(): Promise<RunJob> {
  script.build = async () => built();
  const job = await post("/goofs", { streamerId: STREAMER, description: DESCRIPTION, scenarios: APPROVED });
  return (await settled(job.id)).job;
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-runs-"));
  db = createDb(join(dir, "test.db"));
  files = await readBundle("bingo");

  const app = createHttpServer({
    db,
    // The routes under test resolve a job and nothing else.
    manager: {} as never,
    simulated: {} as never,
    generation: {} as never,
    runs: new RunJobs({ db, cacheRoot: join(dir, "goof-cache"), harness: stub }),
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
  test("with no sentences stops for the streamer to approve them", async () => {
    script.build = async () => ({ outcome: "scenarios", scenarios: SENTENCES });

    const job = await post("/goofs", { streamerId: STREAMER, description: DESCRIPTION });
    const { job: drafted, events } = await settled(job.id);

    assert.equal(drafted.status, "scenarios");
    assert.deepEqual(drafted.scenarios, SENTENCES);
    assert.deepEqual(
      events.map((event) => event.kind),
      ["stage"],
      "the poll carries the run's events"
    );
  });

  test("that triage blocks carries the verdict, and the override reaches the harness", async () => {
    script.build = async () => ({
      outcome: "blocked",
      report: { outcome: "cannot_build", reason: "No viewer count.", missing: "stats", overridable: true },
    });
    const blocked = await post("/goofs", { streamerId: STREAMER, description: "show the viewer count" });
    const first = await settled(blocked.id);
    assert.equal(first.job.status, "blocked");
    assert.equal(first.job.triage?.overridable, true);

    let override: boolean | undefined;
    script.build = async (input) => {
      override = input.override;
      return built();
    };
    const again = await post("/goofs", {
      streamerId: STREAMER,
      description: "show the viewer count",
      override: true,
    });
    const second = await settled(again.id);

    assert.equal(override, true, "the harness is told the gate is skipped");
    assert.equal(second.job.status, "done");
    assert.equal(second.job.overridden, true);
  });

  test("from approved sentences stores version 1 and installs the instance", async () => {
    let submitted: unknown;
    script.build = async (input) => {
      submitted = input.scenarios;
      return built();
    };

    const job = await post("/goofs", { streamerId: STREAMER, description: DESCRIPTION, scenarios: APPROVED });
    const { job: done } = await settled(job.id);

    assert.deepEqual(submitted, APPROVED, "the approved sentences reach the harness as submitted");
    assert.equal(done.status, "done");
    assert.equal(done.result?.name, "Bingo Board");
    assert.equal(done.result?.summary, "A board the streamer writes and marks.");
    assert.deepEqual(done.caveats, ["It does not shout when a square is marked."]);

    const { definitionId, instanceId } = done.result!;
    const versions = db
      .select()
      .from(goofDefinitionVersions)
      .where(eq(goofDefinitionVersions.definitionId, definitionId))
      .all();
    assert.deepEqual(
      versions.map((version) => version.version),
      [1]
    );
    const [instance] = db.select().from(goofInstances).where(eq(goofInstances.id, instanceId!)).all();
    assert.equal(instance.pinnedVersion, 1);
    assert.equal(instance.streamerId, STREAMER);

    const spend = db.select().from(goofUsageEvents).where(eq(goofUsageEvents.runId, job.id)).all();
    assert.deepEqual(
      spend.map((row) => [row.kind, row.inputTokens, row.outputTokens]),
      [["llm", 10, 20]],
      "a model call that never produced a goof is still billed"
    );

    const stranger = await poll(job.id, "someone-else");
    assert.equal(stranger.status, 404, "another streamer holding the id learns nothing");
  });
});

describe("a chat turn", () => {
  test("that changes files writes version 2 and leaves the instance pinned", async () => {
    const stored = await builtJob();
    const { definitionId, instanceId } = stored.result!;
    script.turn = {
      outcome: "ok",
      changed: true,
      files: { ...files, "logic.ts": `${files["logic.ts"]}\n// pink squares\n` },
      scenarios: [...SENTENCES, { text: "the squares are pink", outward: false }],
      reply: "Made them pink.",
      usage: USAGE,
    };

    const job = await post(`/instances/${instanceId}/chat`, { text: "make the squares pink" });
    const { job: done } = await settled(job.id);

    assert.equal(done.status, "done");
    assert.equal(done.result?.version, 2);
    assert.deepEqual(done.result?.changelog, ["The squares are pink now."]);

    const [instance] = db.select().from(goofInstances).where(eq(goofInstances.id, instanceId!)).all();
    assert.equal(instance.pinnedVersion, 1, "a live stream does not change under the streamer");

    const [version] = db
      .select()
      .from(goofDefinitionVersions)
      .where(
        and(
          eq(goofDefinitionVersions.definitionId, definitionId),
          eq(goofDefinitionVersions.version, 2)
        )
      )
      .all();
    assert.equal(version.parentVersion, 1);
    assert.deepEqual(version.changelog, ["The squares are pink now."]);

    const [definition] = db
      .select()
      .from(goofDefinitions)
      .where(eq(goofDefinitions.id, definitionId))
      .all();
    assert.deepEqual(definition.scenarios?.at(-1), { text: "the squares are pink", outward: false });

    const res = await fetch(`${base}/instances/${instanceId}/chat`, { headers });
    const { messages } = (await res.json()) as { messages: ChatTurn[] };
    assert.deepEqual(
      messages.map((message) => [message.role, message.text]),
      [
        ["streamer", "make the squares pink"],
        ["model", "Done."],
      ]
    );
  });

  test("that changes nothing stores no version", async () => {
    const stored = await builtJob();
    const { definitionId, instanceId } = stored.result!;
    script.turn = {
      outcome: "ok",
      changed: false,
      files,
      scenarios: SENTENCES,
      reply: "It already does that.",
      usage: USAGE,
    };

    const job = await post(`/instances/${instanceId}/chat`, { text: "does it mark squares?" });
    const { job: done } = await settled(job.id);

    assert.equal(done.status, "done");
    assert.equal(done.result, undefined);
    const versions = db
      .select()
      .from(goofDefinitionVersions)
      .where(eq(goofDefinitionVersions.definitionId, definitionId))
      .all();
    assert.equal(versions.length, 1);
  });

  test("the gate refuses carries the reason and whether it is overridable", async () => {
    const stored = await builtJob();
    script.turn = {
      outcome: "refused",
      reason: "That needs the platform to read your webcam.",
      overridable: true,
    };

    const job = await post(`/instances/${stored.result!.instanceId}/chat`, { text: "wobble my webcam" });
    const { job: refused } = await settled(job.id);

    assert.equal(refused.status, "blocked");
    assert.equal(refused.triage?.reason, "That needs the platform to read your webcam.");
    assert.equal(refused.triage?.overridable, true);
  });

  test("that fails carries the problems and the sentence in the way", async () => {
    const stored = await builtJob();
    const problems = [
      { file: "logic.test.ts", line: 0, message: `${SENTENCES[0].text}: expected 1 to equal 2` },
    ];
    script.turn = {
      outcome: "failed",
      files,
      problems,
      stuck: false,
      failingScenarios: [SENTENCES[0].text],
      reply: "",
      usage: USAGE,
    };

    const job = await post(`/instances/${stored.result!.instanceId}/chat`, { text: "mark them all" });
    const { job: failed } = await settled(job.id);

    assert.equal(failed.status, "failed");
    assert.deepEqual(failed.problems, problems);
    assert.deepEqual(failed.failingScenarios, [SENTENCES[0].text]);
  });
});

describe("a cancelled job", () => {
  test("ends cancelled, not failed", async () => {
    script.build = (input) =>
      new Promise((_resolve, reject) => {
        input.signal.addEventListener("abort", () => reject(new Error("aborted")));
      });

    const job = await post("/goofs", { streamerId: STREAMER, description: DESCRIPTION });
    const res = await fetch(`${base}/goofs/jobs/${job.id}?streamerId=${STREAMER}`, {
      method: "DELETE",
      headers,
    });
    assert.equal(res.status, 200);

    const { job: cancelled } = await settled(job.id);
    assert.equal(cancelled.status, "cancelled");
  });
});
