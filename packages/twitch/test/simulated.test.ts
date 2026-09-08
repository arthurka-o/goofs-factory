import assert from "node:assert/strict";
import { test } from "node:test";
import type { TwitchEvent } from "@goofs/goof-sdk";
import { SimulatedTwitchSource } from "../src/simulated";
import { TwitchSourceRouter } from "../src/router";
import { normalizeTier } from "../src/normalize";
import { TWITCH_SCOPES } from "../src/scopes";

test("the simulated source delivers the count and every event kind", () => {
  const source = new SimulatedTwitchSource();
  const counts: (number | null)[] = [];
  const events: TwitchEvent[] = [];
  source.onViewerCount((c) => counts.push(c));
  source.onEvent((e) => events.push(e));

  assert.equal(source.viewerCount(), null, "null before the first poll");
  source.setViewers(1200);
  assert.equal(source.viewerCount(), 1200);
  assert.deepEqual(counts, [1200]);

  source.raid({ from: "big_channel", viewers: 40 });
  source.follow("newbie");
  source.subscribe({ from: "supporter", tier: 2 });
  source.resub({ from: "veteran", cumulativeMonths: 12, message: "still here" });
  source.gift({ gifter: null, total: 5 });
  source.cheer({ user: "generous", bits: 500 });
  source.streamOnline();
  source.streamOffline();

  assert.deepEqual(
    events.map((e) => e.type),
    ["raid", "follow", "subscribe", "resub", "gift", "cheer", "stream.online", "stream.offline"]
  );
  const gift = events.find((e) => e.type === "gift");
  assert.equal(gift?.type === "gift" && gift.anonymous, true, "gifter null → anonymous");
  assert.equal(source.streamStatus(), "offline", "offline after streamOffline");
  assert.equal(source.viewerCount(), null, "offline clears the count");
});

test("the router forwards to whichever source it is wired to, and swaps cleanly", () => {
  const a = new SimulatedTwitchSource();
  const b = new SimulatedTwitchSource();
  const router = new TwitchSourceRouter(a);

  const seen: (number | null)[] = [];
  router.onViewerCount((c) => seen.push(c));

  a.setViewers(100);
  assert.deepEqual(seen, [100]);

  router.setActive(b);
  // The swap pushes b's current count so a view is not left stale.
  assert.deepEqual(seen, [100, null]);

  b.setViewers(999);
  assert.deepEqual(seen, [100, null, 999]);

  // a is no longer wired: its updates do not reach the router.
  a.setViewers(7);
  assert.deepEqual(seen, [100, null, 999]);

  router.dispose();
  b.setViewers(1);
  assert.deepEqual(seen, [100, null, 999], "a disposed router forwards nothing");
});

test("tier normalization folds Prime into tier 1", () => {
  assert.equal(normalizeTier("1000"), 1);
  assert.equal(normalizeTier("2000"), 2);
  assert.equal(normalizeTier("3000"), 3);
  assert.equal(normalizeTier("Prime"), 1);
  assert.equal(normalizeTier(null), 1);
});

test("the scope roadmap requests reads only — no write scope beyond chat", () => {
  assert.ok(TWITCH_SCOPES.includes("user:read:chat"));
  assert.ok(TWITCH_SCOPES.includes("user:write:chat"));
  assert.ok(TWITCH_SCOPES.includes("channel:read:subscriptions"));
  const writes = (TWITCH_SCOPES as readonly string[]).filter(
    (s) => s.includes(":manage:") || s === "channel:moderate" || s.startsWith("channel:edit")
  );
  assert.deepEqual(writes, [], "a goof observes the stream; it does not run it");
});
