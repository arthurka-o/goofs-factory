import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

/**
 * The shape a route refuses in, route by route.
 *
 * A refusal is a public contract: the panel reads `body.error` to say what went wrong, and the
 * overlay reads `body.ok`. Those bodies were written out by hand in thirteen routes, and a
 * route that drifted — a 401 that became a 404, an error string that changed — would change
 * what a streamer is told, with nothing to notice it.
 *
 * So this pins the two refusals the panel can meet. No session is a 401 that says so.
 * Someone else's instance is a 404 that confirms nothing — the same answer as an instance that
 * does not exist, because whether an id exists is not another streamer's business.
 *
 * The three routes with no test of their own (`control`, `platform`, `snapshot`) are here too.
 * Their code is unchanged; this is the safety net that says what they answer, so that the
 * shared helper can be folded into them later without anyone guessing.
 */

const dir = await mkdtemp(join(tmpdir(), "goofs-web-errors-"));

process.env.DATABASE_PATH = join(dir, "test.db");
process.env.UPLOADS_DIR = join(dir, "uploads");
process.env.RUNTIME_PUBLIC_URL = "http://runtime.test";
process.env.INTERNAL_API_TOKEN = "internal-token";

const { goofDefinitions, goofInstances, sessions, streamers } = await import("@goofs/db");
const { db } = await import("@/lib/db");

const chatRoute = await import("@/app/api/instances/[id]/chat/route");
const versionRoute = await import("@/app/api/instances/[id]/version/route");
const forkRoute = await import("@/app/api/instances/[id]/fork/route");
const versionsRoute = await import("@/app/api/instances/[id]/versions/route");
const deleteImpactRoute = await import("@/app/api/instances/[id]/delete-impact/route");
const instanceRoute = await import("@/app/api/instances/[id]/route");
const controlRoute = await import("@/app/api/instances/[id]/control/route");
const platformRoute = await import("@/app/api/instances/[id]/platform/route");
const snapshotRoute = await import("@/app/api/instances/[id]/snapshot/route");
const goofsRoute = await import("@/app/api/goofs/route");
const libraryRoute = await import("@/app/api/library/route");
const installRoute = await import("@/app/api/library/[definitionId]/install/route");
const assetsRoute = await import("@/app/api/assets/route");
const assetFileRoute = await import("@/app/api/assets/[file]/route");
const uploadsRoute = await import("@/app/api/uploads/route");
const overlaySnapshotRoute = await import("@/app/overlay/[instanceId]/[token]/snapshot/route");

const INSTANCE = "inst-under-test";
const OWNER_SESSION = "owner-session";
const OTHER_SESSION = "other-session";
const OVERLAY_TOKEN = "the-real-overlay-token";

/** A route, called the way Next calls it. */
type Runner = (req: Request) => Promise<Response>;

const instanceGuarded: { name: string; run: Runner }[] = [
  {
    name: "instances/[id]/chat POST",
    run: (req) => chatRoute.POST(req as never, { params: Promise.resolve({ id: INSTANCE }) }),
  },
  {
    name: "instances/[id]/chat GET",
    run: (req) => chatRoute.GET(req as never, { params: Promise.resolve({ id: INSTANCE }) }),
  },
  {
    name: "instances/[id]/version",
    run: (req) => versionRoute.POST(req as never, { params: Promise.resolve({ id: INSTANCE }) }),
  },
  {
    name: "instances/[id]/fork",
    run: (req) => forkRoute.POST(req as never, { params: Promise.resolve({ id: INSTANCE }) }),
  },
  {
    name: "instances/[id]/versions",
    run: (req) => versionsRoute.GET(req as never, { params: Promise.resolve({ id: INSTANCE }) }),
  },
  {
    name: "instances/[id]/delete-impact",
    run: (req) => deleteImpactRoute.GET(req as never, { params: Promise.resolve({ id: INSTANCE }) }),
  },
  {
    name: "instances/[id] DELETE",
    run: (req) => instanceRoute.DELETE(req as never, { params: Promise.resolve({ id: INSTANCE }) }),
  },
  {
    name: "instances/[id]/control",
    run: (req) => controlRoute.POST(req as never, { params: Promise.resolve({ id: INSTANCE }) }),
  },
  {
    name: "instances/[id]/platform",
    run: (req) => platformRoute.POST(req as never, { params: Promise.resolve({ id: INSTANCE }) }),
  },
  {
    name: "instances/[id]/snapshot",
    run: (req) => snapshotRoute.GET(req as never, { params: Promise.resolve({ id: INSTANCE }) }),
  },
];

const sessionGuarded: { name: string; run: Runner }[] = [
  { name: "api/goofs", run: (req) => goofsRoute.POST(req as never) },
  { name: "api/library", run: (req) => libraryRoute.GET(req as never) },
  {
    name: "api/library/[definitionId]/install",
    run: (req) =>
      installRoute.POST(req as never, { params: Promise.resolve({ definitionId: "def-1" }) }),
  },
  { name: "api/assets GET", run: (req) => assetsRoute.GET(req as never) },
  { name: "api/assets POST", run: (req) => assetsRoute.POST(req as never) },
  {
    name: "api/assets/[file] PATCH",
    run: (req) => assetFileRoute.PATCH(req as never, { params: Promise.resolve({ file: "x.png" }) }),
  },
  {
    name: "api/assets/[file] DELETE",
    run: (req) => assetFileRoute.DELETE(req as never, { params: Promise.resolve({ file: "x.png" }) }),
  },
  { name: "api/uploads", run: (req) => uploadsRoute.POST(req as never) },
];

before(() => {
  db.insert(streamers).values({ id: "streamer-1" }).run();
  db.insert(streamers).values({ id: "streamer-2" }).run();
  db.insert(sessions)
    .values({
      id: OWNER_SESSION,
      streamerId: "streamer-1",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    .run();
  db.insert(sessions)
    .values({
      id: OTHER_SESSION,
      streamerId: "streamer-2",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    .run();
  db.insert(goofDefinitions).values({ id: "def-1", name: "Under test" }).run();
  db.insert(goofInstances)
    .values({
      id: INSTANCE,
      streamerId: "streamer-1",
      goofDefinitionId: "def-1",
      pinnedVersion: 1,
      overlayToken: OVERLAY_TOKEN,
    })
    .run();
});

after(() => rm(dir, { recursive: true, force: true }));

describe("every guarded route refuses in the same shape", () => {
  for (const route of [...instanceGuarded, ...sessionGuarded]) {
    test(`${route.name} without a session is a 401 that says so`, async () => {
      const res = await route.run(new Request("http://web.test/x"));

      assert.equal(res.status, 401);
      assert.deepEqual(await res.json(), { ok: false, error: "Sign in first." });
    });
  }
});

describe("an instance that is not the streamer's confirms nothing", () => {
  for (const route of instanceGuarded) {
    test(`${route.name} is a 404 for someone else's instance`, async () => {
      const res = await route.run(
        new Request("http://web.test/x", { headers: { cookie: `gf_session=${OTHER_SESSION}` } })
      );

      assert.equal(res.status, 404);
      assert.deepEqual(await res.json(), { ok: false, error: "No such goof" });
    });
  }
});

describe("the overlay's token gate answers JSON, not a page", () => {
  test("a wrong token is a 404 in the shape the overlay's own client reads", async () => {
    const res = await overlaySnapshotRoute.GET(new Request("http://web.test/x"), {
      params: Promise.resolve({ instanceId: INSTANCE, token: "not-the-token" }),
    });

    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { ok: false, error: "Not found" });
  });
});
