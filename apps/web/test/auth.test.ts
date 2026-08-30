import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

/**
 * The auth pieces that do not need a request context: the cookie-token lookup, the per-instance
 * ownership gate, and the three-way streamer upsert that runs at the end of sign-in.
 *
 * `createSession` / `getSession` themselves lean on `next/headers` `cookies()` and are covered by
 * the manual end-to-end pass, not here.
 *
 * Same `process.env`-before-import discipline as `routes.test.ts` — `@/lib/db` opens the
 * database at module scope.
 */

const dir = await mkdtemp(join(tmpdir(), "goofs-auth-"));
process.env.DATABASE_PATH = join(dir, "test.db");
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.STREAMER_ID = "dev-streamer";
process.env.TWITCH_LOGIN = "dogfood_dan";

const { sessions, streamers, goofDefinitions, goofInstances } = await import("@goofs/db");
const { db } = await import("@/lib/db");
const { sessionFromRequest, instanceGuardFromRequest, resolveStreamerForTwitch } = await import(
  "@/lib/auth"
);

const TOKENS = { accessToken: "access", refreshToken: "refresh" };
const user = (over: Partial<Parameters<typeof resolveStreamerForTwitch>[0]> = {}) => ({
  id: "tw-1",
  login: "someone",
  displayName: "Someone",
  profileImageUrl: "https://cdn/x.png",
  ...over,
});

function reqWithCookie(value: string): Request {
  return new Request("http://web.test/", { headers: { cookie: value } });
}

before(() => {
  db.insert(goofDefinitions).values({ id: "def-1", name: "Under test" }).run();
});

beforeEach(() => {
  db.delete(goofInstances).run();
  db.delete(sessions).run();
  db.delete(streamers).run();
});

after(() => rm(dir, { recursive: true, force: true }));

describe("sessionFromRequest", () => {
  test("no cookie is no session", () => {
    assert.equal(sessionFromRequest(new Request("http://web.test/")), null);
  });

  test("a live token resolves to its streamer", () => {
    db.insert(streamers).values({ id: "s1", twitchDisplayName: "Ess One" }).run();
    db.insert(sessions)
      .values({ id: "tok", streamerId: "s1", expiresAt: new Date(Date.now() + 60_000).toISOString() })
      .run();

    const session = sessionFromRequest(reqWithCookie("gf_session=tok"));
    assert.equal(session?.streamerId, "s1");
    assert.equal(session?.streamer.twitchDisplayName, "Ess One");
  });

  test("an expired token is rejected and swept", () => {
    db.insert(streamers).values({ id: "s1" }).run();
    db.insert(sessions)
      .values({ id: "old", streamerId: "s1", expiresAt: new Date(Date.now() - 1).toISOString() })
      .run();

    assert.equal(sessionFromRequest(reqWithCookie("gf_session=old")), null);
    assert.equal(db.select().from(sessions).all().length, 0);
  });
});

describe("instanceGuardFromRequest", () => {
  beforeEach(() => {
    db.insert(streamers).values({ id: "owner" }).run();
    db.insert(streamers).values({ id: "other" }).run();
    db.insert(sessions)
      .values({
        id: "owner-tok",
        streamerId: "owner",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })
      .run();
    db.insert(goofInstances)
      .values({
        id: "inst-1",
        streamerId: "owner",
        goofDefinitionId: "def-1",
        pinnedVersion: 1,
        overlayToken: "t",
      })
      .run();
  });

  test("no session → 401", () => {
    const out = instanceGuardFromRequest(new Request("http://web.test/"), "inst-1");
    assert.deepEqual(out, { status: 401, error: "Sign in first." });
  });

  test("someone else's instance → 404, not 403", () => {
    db.insert(sessions)
      .values({
        id: "other-tok",
        streamerId: "other",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })
      .run();
    const out = instanceGuardFromRequest(reqWithCookie("gf_session=other-tok"), "inst-1");
    assert.equal("status" in out && out.status, 404);
  });

  test("the owner is let through", () => {
    const out = instanceGuardFromRequest(reqWithCookie("gf_session=owner-tok"), "inst-1");
    assert.equal("session" in out && out.session.streamerId, "owner");
  });
});

describe("resolveStreamerForTwitch", () => {
  test("a returning Twitch user keeps their row and gets fresh tokens", () => {
    db.insert(streamers).values({ id: "s1", twitchUserId: "tw-1", twitchLogin: "someone" }).run();

    const id = resolveStreamerForTwitch(user(), TOKENS);

    assert.equal(id, "s1");
    const row = db.select().from(streamers).all()[0];
    assert.ok(row.twitchAccessTokenEnc, "tokens stored");
    assert.equal(db.select().from(streamers).all().length, 1, "no new row");
  });

  test("the dogfood login claims the unclaimed seeded row", () => {
    db.insert(streamers).values({ id: "dev-streamer" }).run();

    const id = resolveStreamerForTwitch(user({ login: "Dogfood_Dan", id: "tw-9" }), TOKENS);

    assert.equal(id, "dev-streamer");
    assert.equal(db.select().from(streamers).all().length, 1);
  });

  test("a stranger gets a fresh streamer row", () => {
    db.insert(streamers).values({ id: "dev-streamer", twitchUserId: "tw-owner" }).run();

    const id = resolveStreamerForTwitch(user({ login: "stranger", id: "tw-2" }), TOKENS);

    assert.match(id, /^streamer_/);
    assert.equal(db.select().from(streamers).all().length, 2);
  });

  test("the seeded row is not claimed once it already has a Twitch identity", () => {
    db.insert(streamers)
      .values({ id: "dev-streamer", twitchUserId: "tw-owner", twitchLogin: "dogfood_dan" })
      .run();

    const id = resolveStreamerForTwitch(user({ login: "dogfood_dan", id: "tw-new" }), TOKENS);

    assert.match(id, /^streamer_/, "a second person with the dogfood login is still their own tenant");
  });
});
