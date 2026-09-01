import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

/**
 * The two one-line defences the web app rests on, and nothing else here.
 *
 * Both are correct today and both would go unnoticed if a refactor dropped them: the overlay
 * URL's token is what stops a guessed instance id pulling up a streamer's private overlay,
 * and the `basename()` in the uploads route is the only thing standing between an attacker-
 * shaped path segment and `readFile`. Neither is exercised by the browser harness, which
 * only ever walks the happy path with the token it was handed.
 *
 * Route handlers are plain functions, so this needs no Next server — just an env pointed at
 * a scratch database and a stubbed `fetch` where a handler would call the runtime.
 *
 * `process.env` is written before the first import on purpose. `@/lib/env` reads it at module
 * scope and `@/lib/db` opens the database at module scope off the back of that, so a static
 * import here would open the developer's real `data/goofs.db`.
 */

const dir = await mkdtemp(join(tmpdir(), "goofs-web-"));
const uploadsDir = join(dir, "uploads");

process.env.DATABASE_PATH = join(dir, "test.db");
process.env.UPLOADS_DIR = uploadsDir;
process.env.RUNTIME_PUBLIC_URL = "http://runtime.test";
process.env.INTERNAL_API_TOKEN = "internal-token";

const {
  generationEvents,
  generationRuns,
  goofDefinitions,
  goofInstances,
  sessions,
  streamers,
} = await import("@goofs/db");
const { db } = await import("@/lib/db");
const { eq } = await import("drizzle-orm");
const uploads = await import("@/app/api/uploads/[file]/route");
const assetsRoute = await import("@/app/api/assets/route");
const assetFileRoute = await import("@/app/api/assets/[file]/route");
const goofs = await import("@/app/api/goofs/route");
const devRequestDelete = await import("@/app/api/dev/requests/[runId]/route");
const libraryRoute = await import("@/app/api/library/route");
const installRoute = await import("@/app/api/library/[definitionId]/install/route");
const versionsRoute = await import("@/app/api/instances/[id]/versions/route");
const reviseRoute = await import("@/app/api/instances/[id]/revise/route");
const versionRoute = await import("@/app/api/instances/[id]/version/route");
const forkRoute = await import("@/app/api/instances/[id]/fork/route");
const instanceRoute = await import("@/app/api/instances/[id]/route");
const deleteImpactRoute = await import("@/app/api/instances/[id]/delete-impact/route");
const viewChunk = await import("@/app/overlay/[instanceId]/[token]/view/[hash]/route");

const INSTANCE = "inst-under-test";
const TOKEN = "the-real-overlay-token";
const HASH = "abc123";
const SESSION = "test-session-token";

const realFetch = globalThis.fetch;

before(async () => {
  await mkdir(uploadsDir, { recursive: true });

  db.insert(streamers).values({ id: "streamer-1" }).run();
  db.insert(sessions)
    .values({
      id: SESSION,
      streamerId: "streamer-1",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    .run();
  db.insert(goofDefinitions).values({ id: "def-1", name: "Under test" }).run();
  // No version row: the gate reads the instance and nothing else, and a bundle these tests
  // never compile has no business existing in their fixture.
  db.insert(goofInstances)
    .values({
      id: INSTANCE,
      streamerId: "streamer-1",
      goofDefinitionId: "def-1",
      pinnedVersion: 1,
      overlayToken: TOKEN,
    })
    .run();
});

after(async () => {
  globalThis.fetch = realFetch;
  await rm(dir, { recursive: true, force: true });
});

/** Records that the runtime was reached, and answers as it would. */
function captureRuntime(body = "export const mount = () => {};", status = 200) {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL) => {
    calls.push(String(url));
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  return calls;
}

describe("the uploads route serves images and nothing else", () => {
  /**
   * The assertion the `basename()` exists for. `secret.png` is a real, readable file with an
   * allowed extension sitting one directory above the uploads root — so this 404 is the guard
   * firing, not the file being absent. Drop the `basename()` and the same request returns it.
   */
  test("a path segment cannot climb out of the uploads directory", async () => {
    await writeFile(join(dir, "secret.png"), "not yours");

    const res = await GET_upload("../secret.png");

    assert.equal(res.status, 404);
    assert.notEqual(await res.text(), "not yours");
  });

  test("an encoded traversal fares no better", async () => {
    const res = await GET_upload("..%2Fsecret.png");
    assert.equal(res.status, 404);
  });

  /** The allow-list is on the extension, so anything that is not an image is not served. */
  test("a file that is not an image is refused even when it exists", async () => {
    await writeFile(join(uploadsDir, "notes.txt"), "plain text");

    const res = await GET_upload("notes.txt");

    assert.equal(res.status, 404);
    assert.match(await res.text(), /Not an image/);
  });

  test("an uploaded image is served with the type its extension claims", async () => {
    await writeFile(join(uploadsDir, "avatar.png"), "pretend png bytes");

    const res = await GET_upload("avatar.png");

    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.equal(await res.text(), "pretend png bytes");
  });

  function GET_upload(file: string): Promise<Response> {
    return uploads.GET(new Request("http://web.test/api/uploads/x"), {
      params: Promise.resolve({ file }),
    });
  }
});

describe("the asset library is per-streamer and typed", () => {
  const COOKIE = `gf_session=${SESSION}`;

  function upload(file: File, cookie: string | null = COOKIE): Promise<Response> {
    const form = new FormData();
    form.set("file", file);
    return assetsRoute.POST(
      new Request("http://web.test/api/assets", {
        method: "POST",
        headers: cookie ? { cookie } : {},
        body: form,
      }) as never
    );
  }

  function list(kind?: string, cookie: string | null = COOKIE): Promise<Response> {
    const url = kind
      ? `http://web.test/api/assets?kind=${kind}`
      : "http://web.test/api/assets";
    return assetsRoute.GET(
      new Request(url, { headers: cookie ? { cookie } : {} }) as never
    );
  }

  function patch(idOrFile: string, body: unknown, cookie: string | null = COOKIE) {
    return assetFileRoute.PATCH(
      new Request(`http://web.test/api/assets/${idOrFile}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          ...(cookie ? { cookie } : {}),
        },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ file: idOrFile }) }
    );
  }

  function del(idOrFile: string, cookie: string | null = COOKIE) {
    return assetFileRoute.DELETE(
      new Request(`http://web.test/api/assets/${idOrFile}`, {
        method: "DELETE",
        headers: cookie ? { cookie } : {},
      }),
      { params: Promise.resolve({ file: idOrFile }) }
    );
  }

  async function uploadOne(name: string): Promise<{ id: string; url: string }> {
    const res = await upload(new File(["ID3 x"], name, { type: "audio/mpeg" }));
    const { asset } = (await res.json()) as { asset: { id: string; url: string } };
    return asset;
  }

  test("upload needs a session", async () => {
    const res = await upload(new File(["x"], "a.mp3", { type: "audio/mpeg" }), null);
    assert.equal(res.status, 401);
  });

  test("an audio upload is stored, listed by kind, and served back", async () => {
    const res = await upload(new File(["ID3 pretend"], "Airhorn.mp3", { type: "audio/mpeg" }));
    assert.equal(res.status, 200);
    const { asset } = (await res.json()) as { asset: { id: string; url: string; kind: string; name: string } };
    assert.equal(asset.kind, "audio");
    assert.equal(asset.name, "Airhorn");
    assert.match(asset.url, /^\/api\/assets\/[0-9a-f-]{36}\.mp3$/);

    const audio = (await (await list("audio")).json()) as { assets: { id: string }[] };
    assert.ok(audio.assets.some((a) => a.id === asset.id), "it shows up in the audio list");

    const images = (await (await list("image")).json()) as { assets: unknown[] };
    assert.equal(images.assets.length, 0, "and not in the image list");

    const served = await assetFileRoute.GET(new Request("http://web.test/x"), {
      params: Promise.resolve({ file: asset.url.split("/").pop()! }),
    });
    assert.equal(served.status, 200);
    assert.equal(served.headers.get("content-type"), "audio/mpeg");
    assert.equal(await served.text(), "ID3 pretend");
  });

  test("a non-media file is refused", async () => {
    const res = await upload(new File(["<script>"], "x.html", { type: "text/html" }));
    assert.equal(res.status, 415);
  });

  test("one streamer's library is invisible to another", async () => {
    db.insert(streamers).values({ id: "streamer-2" }).run();
    db.insert(sessions)
      .values({
        id: "session-2",
        streamerId: "streamer-2",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })
      .run();

    await upload(new File(["mine"], "secret.mp3", { type: "audio/mpeg" }));
    const theirs = (await (await list(undefined, "gf_session=session-2")).json()) as {
      assets: unknown[];
    };
    assert.equal(theirs.assets.length, 0);
  });

  test("a listed asset carries its size", async () => {
    await upload(new File(["twelve bytes"], "Size.mp3", { type: "audio/mpeg" }));
    const { assets: rows } = (await (await list("audio")).json()) as {
      assets: { name: string; bytes: number }[];
    };
    const row = rows.find((r) => r.name === "Size");
    assert.equal(row?.bytes, 12);
  });

  test("rename needs a session, and a non-empty name", async () => {
    const asset = await uploadOne("Before.mp3");

    assert.equal((await patch(asset.id, { name: "After" }, null)).status, 401);
    assert.equal((await patch(asset.id, { name: "   " })).status, 400);

    const ok = await patch(asset.id, { name: "  After   the   rename " });
    assert.equal(ok.status, 200);
    const { asset: renamed } = (await ok.json()) as { asset: { name: string } };
    assert.equal(renamed.name, "After the rename");
  });

  test("a streamer cannot rename or delete an asset they do not own", async () => {
    const mine = await uploadOne("Mine.mp3");
    const other = "gf_session=session-2";
    assert.equal((await patch(mine.id, { name: "Yours" }, other)).status, 404);
    assert.equal((await del(mine.id, other)).status, 404);

    // still there, still named as I left it
    const { assets: rows } = (await (await list("audio")).json()) as {
      assets: { id: string; name: string }[];
    };
    assert.equal(rows.find((r) => r.id === mine.id)?.name, "Mine");
  });

  test("delete removes the row and 404s the file", async () => {
    const asset = await uploadOne("Doomed.mp3");
    const fileSeg = asset.url.split("/").pop()!;

    assert.equal((await del(asset.id)).status, 200);
    assert.equal((await del(asset.id)).status, 404);

    const { assets: rows } = (await (await list("audio")).json()) as {
      assets: { id: string }[];
    };
    assert.ok(!rows.some((r) => r.id === asset.id));

    const served = await assetFileRoute.GET(new Request("http://web.test/x"), {
      params: Promise.resolve({ file: fileSeg }),
    });
    assert.equal(served.status, 404);
  });
});

describe("the overlay token gates the view chunk", () => {
  /**
   * Not just "the response is a 404": the runtime must never have been asked. The token is
   * checked before anything is proxied, so a wrong one costs an attacker no information about
   * whether the instance or the chunk exists.
   */
  test("a wrong token is refused without the runtime hearing about it", async () => {
    const calls = captureRuntime();

    const res = await GET_chunk(INSTANCE, "not-the-token");

    assert.equal(res.status, 404);
    assert.deepEqual(calls, [], "the gate must sit in front of the proxy, not behind it");
  });

  test("an instance that does not exist is refused the same way", async () => {
    const calls = captureRuntime();

    const res = await GET_chunk("inst-invented", TOKEN);

    assert.equal(res.status, 404);
    assert.deepEqual(calls, []);
  });

  test("the right token proxies the chunk through as a module", async () => {
    captureRuntime();

    const res = await GET_chunk(INSTANCE, TOKEN);

    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /javascript/);
    assert.match(await res.text(), /mount/);
  });

  /** The token is per instance, so one instance's token must not open another's overlay. */
  test("a token that is valid for another instance does not transfer", async () => {
    db.insert(goofInstances)
      .values({
        id: "inst-someone-else",
        streamerId: "streamer-1",
        goofDefinitionId: "def-1",
        pinnedVersion: 1,
        overlayToken: "a-different-token",
      })
      .run();
    const calls = captureRuntime();

    const res = await GET_chunk("inst-someone-else", TOKEN);

    assert.equal(res.status, 404);
    assert.deepEqual(calls, []);
  });

  function GET_chunk(instanceId: string, token: string): Promise<Response> {
    return viewChunk.GET(new Request("http://web.test/overlay"), {
      params: Promise.resolve({ instanceId, token, hash: HASH }),
    });
  }
});

/**
 * The approved sentences crossing the one hop between the browser and the runtime.
 *
 * Worth a test because the failure is silent in the worst way: scenarios dropped here reach
 * the runtime as an empty list, which is the shape meaning "this is the first call, draft
 * some" — so a lost approval reads as a fresh description and the streamer is shown the
 * review screen again instead of a goof.
 */
describe("starting a generation", () => {
  function captureBody(): { sent: string[] } {
    const sent: string[] = [];
    globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
      sent.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ ok: true, job: { id: "job-1" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    return { sent };
  }

  const post = (body: unknown, { cookie = `gf_session=${SESSION}` } = {}) =>
    goofs.POST(
      new Request("http://web.test/api/goofs", {
        method: "POST",
        headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body),
      }) as never
    );

  test("a request with no session is refused before the runtime is troubled", async () => {
    const { sent } = captureBody();

    const res = await post({ description: "a spotlight goof" }, { cookie: "" });

    assert.equal(res.status, 401);
    assert.deepEqual(sent, []);
  });

  test("an empty description is refused before the runtime is troubled", async () => {
    const { sent } = captureBody();

    const res = await post({ description: "   " });

    assert.equal(res.status, 400);
    assert.deepEqual(sent, []);
  });

  test("approved sentences reach the runtime as they were sent, with the signed-in streamer", async () => {
    const { sent } = captureBody();
    const scenarios = [{ text: "viewers type !play to join", outward: false, edited: true }];

    const res = await post({ description: "a spotlight goof", scenarios });

    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(sent[0]), {
      streamerId: "streamer-1",
      description: "a spotlight goof",
      override: false,
      scenarios,
    });
  });

  test("a first call carries no sentences, which is what asks for a draft", async () => {
    const { sent } = captureBody();

    await post({ description: "a spotlight goof" });

    assert.deepEqual(JSON.parse(sent[0]).scenarios, []);
  });
});

describe("deleting a generation run from the dev reader", () => {
  const del = (runId: string) =>
    devRequestDelete.DELETE(new Request("http://web.test/api/dev/requests/x", { method: "DELETE" }) as never, {
      params: Promise.resolve({ runId }),
    });

  test("removes the run and cascades its events, then 404s on the second try", async () => {
    db.insert(generationRuns)
      .values({ id: "run-web-del", streamerId: "streamer-1", description: "a goof" })
      .run();
    db.insert(generationEvents)
      .values({ id: "ev-web-del", runId: "run-web-del", seq: 1, kind: "triage", status: "ok" })
      .run();

    const first = await del("run-web-del");
    assert.equal(first.status, 200);
    assert.equal(
      db.select().from(generationRuns).where(eq(generationRuns.id, "run-web-del")).all().length,
      0
    );
    assert.equal(
      db
        .select()
        .from(generationEvents)
        .where(eq(generationEvents.runId, "run-web-del"))
        .all().length,
      0,
      "the events go with the run"
    );

    const second = await del("run-web-del");
    assert.equal(second.status, 404);
  });
});

describe("library, versions, and step-13 routes", () => {
  const COOKIE = `gf_session=${SESSION}`;

  test("the library list needs a session", async () => {
    const res = await libraryRoute.GET(
      new Request("http://web.test/api/library") as never
    );
    assert.equal(res.status, 401);
  });

  test("a signed-in library list reaches the runtime", async () => {
    const calls = captureRuntime(JSON.stringify({ ok: true, goofs: [] }));
    const res = await libraryRoute.GET(
      new Request("http://web.test/api/library", { headers: { cookie: COOKIE } }) as never
    );
    assert.equal(res.status, 200);
    assert.ok(
      calls.some((u) => u.includes("/library?") && u.includes("streamerId=streamer-1")),
      "the library list is scoped to the signed-in streamer"
    );
  });

  test("install proxies with the signed-in streamer, not a client value", async () => {
    const calls: { url: string; body: string }[] = [];
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ ok: true, instanceId: "inst-new", version: 3 }));
    }) as unknown as typeof fetch;

    const res = await installRoute.POST(
      new Request("http://web.test/api/library/def-x/install", {
        method: "POST",
        headers: { cookie: COOKIE },
        body: JSON.stringify({ streamerId: "someone-elses-id" }),
      }) as never,
      { params: Promise.resolve({ definitionId: "def-x" }) }
    );
    assert.equal(res.status, 200);
    assert.match(calls[0].body, /streamer-1/, "the route uses the session's streamer");
    assert.doesNotMatch(calls[0].body, /someone-elses-id/);
  });

  test("versions / revise / version / fork all 404 for a non-owner", async () => {
    const other = "other-session";
    db.insert(streamers).values({ id: "streamer-2" }).onConflictDoNothing().run();
    db.insert(sessions)
      .values({
        id: other,
        streamerId: "streamer-2",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })
      .run();
    const cookie = `gf_session=${other}`;

    const versions = await versionsRoute.GET(
      new Request(`http://web.test/api/instances/${INSTANCE}/versions`, {
        headers: { cookie },
      }) as never,
      { params: Promise.resolve({ id: INSTANCE }) }
    );
    assert.equal(versions.status, 404);

    const revise = await reviseRoute.POST(
      new Request(`http://web.test/api/instances/${INSTANCE}/revise`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ feedback: "change it" }),
      }) as never,
      { params: Promise.resolve({ id: INSTANCE }) }
    );
    assert.equal(revise.status, 404);

    const version = await versionRoute.POST(
      new Request(`http://web.test/api/instances/${INSTANCE}/version`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ version: 2 }),
      }) as never,
      { params: Promise.resolve({ id: INSTANCE }) }
    );
    assert.equal(version.status, 404);

    const fork = await forkRoute.POST(
      new Request(`http://web.test/api/instances/${INSTANCE}/fork`, {
        method: "POST",
        headers: { cookie },
      }) as never,
      { params: Promise.resolve({ id: INSTANCE }) }
    );
    assert.equal(fork.status, 404);

    const impact = await deleteImpactRoute.GET(
      new Request(`http://web.test/api/instances/${INSTANCE}/delete-impact`, {
        headers: { cookie },
      }) as never,
      { params: Promise.resolve({ id: INSTANCE }) }
    );
    assert.equal(impact.status, 404);

    const del = await instanceRoute.DELETE(
      new Request(`http://web.test/api/instances/${INSTANCE}`, {
        method: "DELETE",
        headers: { cookie },
      }) as never,
      { params: Promise.resolve({ id: INSTANCE }) }
    );
    assert.equal(del.status, 404);
  });

  test("the owner's delete-impact and delete reach the runtime", async () => {
    const calls = captureRuntime(JSON.stringify({ ok: true, impact: { kind: "custom" } }));
    const impact = await deleteImpactRoute.GET(
      new Request(`http://web.test/api/instances/${INSTANCE}/delete-impact`, {
        headers: { cookie: COOKIE },
      }) as never,
      { params: Promise.resolve({ id: INSTANCE }) }
    );
    assert.equal(impact.status, 200);
    assert.ok(calls.some((u) => u.endsWith(`/instances/${INSTANCE}/delete-impact`)));

    captureRuntime(JSON.stringify({ ok: true, deletedDefinition: true }));
    const del = await instanceRoute.DELETE(
      new Request(`http://web.test/api/instances/${INSTANCE}`, {
        method: "DELETE",
        headers: { cookie: COOKIE },
      }) as never,
      { params: Promise.resolve({ id: INSTANCE }) }
    );
    assert.equal(del.status, 200);
    const body = (await del.json()) as { deletedDefinition: boolean };
    assert.equal(body.deletedDefinition, true);
  });

  test("the owner's revise reaches the runtime and returns the job", async () => {
    captureRuntime(JSON.stringify({ ok: true, job: { id: "job-rev", status: "running" } }));
    const res = await reviseRoute.POST(
      new Request(`http://web.test/api/instances/${INSTANCE}/revise`, {
        method: "POST",
        headers: { cookie: COOKIE, "content-type": "application/json" },
        body: JSON.stringify({ feedback: "make the name bigger" }),
      }) as never,
      { params: Promise.resolve({ id: INSTANCE }) }
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { job: { id: string } };
    assert.equal(body.job.id, "job-rev");
  });

  test("revise with no feedback is a 400 before the runtime is touched", async () => {
    const calls = captureRuntime();
    const res = await reviseRoute.POST(
      new Request(`http://web.test/api/instances/${INSTANCE}/revise`, {
        method: "POST",
        headers: { cookie: COOKIE, "content-type": "application/json" },
        body: JSON.stringify({ feedback: "   " }),
      }) as never,
      { params: Promise.resolve({ id: INSTANCE }) }
    );
    assert.equal(res.status, 400);
    assert.equal(calls.length, 0);
  });
});
