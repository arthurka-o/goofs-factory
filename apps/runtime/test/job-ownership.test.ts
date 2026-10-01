import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { createDb, type Db } from "@goofs/db";
import type { GenerationJob } from "@goofs/types";
import { GenerationJobs } from "../src/goof/generation";
import { createHttpServer } from "../src/httpServer";
import { env } from "../src/env";
import { GOOFS_DIR, readBundle, waitFor } from "./harness";
import { APPROVED, answerFor, scriptedProvider } from "./creationHarness";

/**
 * Who may read a generation job.
 *
 * `GET /goofs/jobs/:id` resolved on the job id alone for two months, which made it the one
 * route in the internal API that would hand a stranger another streamer's work: the response
 * carries the job (its description, its drafted sentences, its per-round problems) *and* the
 * tool rows, so the leak was the whole run rather than a status flag. The id is a UUID, which
 * is not a control — a description is quoted in a public stream, a support thread or a chat
 * message sooner than anyone expects, and the person who has it can then watch the build.
 *
 * These go through HTTP rather than calling `GenerationJobs.get` directly, because the defect
 * lived in the route's shape — a query parameter nothing required — and a method-level test
 * would pass against the old code as long as the method itself were correct.
 */

let dir: string;
let db: Db;
let cacheRoot: string;
let server: Server;
let base: string;
let jobs: GenerationJobs;

const OWNER = "owner-streamer";
const STRANGER = "stranger-streamer";

/** A job that has finished drafting and is waiting for the streamer — the poll's steady state. */
async function parkedJob(streamerId: string): Promise<string> {
  const id = jobs.start("a bingo board my chat can fill in", {
    streamerId,
    scenarios: APPROVED,
  }).id;
  await waitFor(
    () => jobs.get(id, streamerId)?.status === "done",
    "the generation finished",
    60_000
  );
  return id;
}

async function poll(jobId: string, streamerId?: string): Promise<{ status: number; body: any }> {
  const query = streamerId === undefined ? "" : `?streamerId=${encodeURIComponent(streamerId)}`;
  const res = await fetch(`${base}/goofs/jobs/${jobId}${query}`, {
    headers: { authorization: `Bearer ${env.internalApiToken}` },
  });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-job-ownership-"));
  db = createDb(join(dir, "test.db"));
  cacheRoot = join(dir, "goof-cache");
  const bundle = await readBundle("bingo");
  jobs = new GenerationJobs({
    db,
    goofsDir: GOOFS_DIR,
    cacheRoot,
    streamerId: OWNER,
    resolveProvider: () => scriptedProvider(answerFor(bundle)),
  });

  const app = createHttpServer({
    db,
    // The routes under test resolve a generation job and nothing else; the manager, the chat
    // source and the compiled-bundle machinery are not reachable from them.
    manager: {} as never,
    simulated: {} as never,
    generation: jobs,
  });
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object", "the test server is listening on a port");
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("a job is readable only by the streamer it belongs to", () => {
  test("the owner polls their own job and gets the run", async () => {
    const jobId = await parkedJob(OWNER);

    const { status, body } = await poll(jobId, OWNER);

    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal((body.job as GenerationJob).id, jobId);
    assert.ok(Array.isArray(body.toolEvents), "the tool rows ride along with the job");
  });

  test("another streamer holding the id gets 404, and learns nothing", async () => {
    const jobId = await parkedJob(OWNER);

    const { status, body } = await poll(jobId, STRANGER);

    assert.equal(status, 404, "absent rather than forbidden — a 403 would confirm the id");
    assert.equal(body.ok, false);
    assert.equal(body.job, undefined, "no job, and so no description and no round problems");
    assert.equal(body.toolEvents, undefined);
  });

  test("a poll with no streamer at all is refused rather than resolved", async () => {
    const jobId = await parkedJob(OWNER);

    const { status, body } = await poll(jobId);

    // The old route answered 200 here with the whole run, because there was no streamer to
    // check against.
    assert.equal(status, 400);
    assert.match(body.error, /streamerId is required/);
  });

  test("the check holds for a job that is still running", async () => {
    const jobId = await parkedJob(OWNER);

    // Resolution is on the streamer id, not on a status, so there is no window in which a
    // running job is readable and a finished one is not.
    const stranger = await poll(jobId, STRANGER);
    assert.equal(stranger.status, 404);

    const owner = await poll(jobId, OWNER);
    assert.equal(owner.status, 200);
  });
});
