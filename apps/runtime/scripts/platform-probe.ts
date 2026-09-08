/**
 * Connects to the real Twitch **platform** surface — Helix `GET /streams` and the EventSub
 * WebSocket behind `goof.twitch` — with the stored credentials, and reports what actually
 * happened.
 *
 * The sibling of `twitch-probe`, which covers chat. Same reason both exist: `TwitchPlatformSource`
 * degrades to *silence*, and a rejected EventSub subscription, an expired grant, and a channel
 * where nothing has happened all present identically to a goof. There is no way to *simulate* a
 * real raid or sub against production Twitch — `SimulatedTwitchSource` drives rehearsals and unit
 * tests and talks to nothing real — so the only honest check is to connect for real and confirm,
 * per subscription type, that Twitch **accepted** it. That acceptance is what separates "quiet
 * channel" from "broken integration".
 *
 * What it verifies:
 *   1. Auth — the stored user token refreshes and its grant covers the event scopes.
 *   2. Viewer count / stream phase — one real Helix `GET /streams`, the exact call
 *      `TwitchPlatformSource.pollViewers()` makes. This half is fully verifiable: it is a plain
 *      request/response.
 *   3. EventSub acceptance — opens a WS listener and subscribes to every type
 *      `TwitchPlatformSource.subscribeAll()` registers, then reports the `onSubscriptionCreate`
 *      outcome per type (`enabled` / a failure message / revoked). A rejected subscription
 *      (missing scope, bad condition) is the invisible failure. Note: `subscription.verified` is
 *      not the signal — see {@link Outcome}.
 *   4. Decode path — holds the socket open for `[seconds]` and prints any real event that fires.
 *      Usually nothing does, and that is not a failure: step 3 already proved the socket works.
 *
 * `--trigger` prints the real operator actions that make an event fire (go live, follow from
 * another account, cheer one bit, raid from a second channel) — there is no way to simulate one
 * over the production socket, so this is just a checklist.
 *
 *   pnpm --filter @goofs/runtime platform-probe -- [seconds] [--trigger]
 */
import { eq } from "drizzle-orm";
import { EventSubWsListener } from "@twurple/eventsub-ws";
import { streamers } from "@goofs/db";
// Also imported for its side effect: it is what anchors `.env` to the repo root.
import { env } from "../src/env";
import { db } from "../src/db";
import { TwitchAuthSession } from "@goofs/twitch/real";
import { TWITCH_SCOPES } from "../src/chatSource/twitch";

const args = process.argv.slice(2).filter((arg) => arg !== "--" && !arg.startsWith("--"));
const listenSeconds = Number(args[0]) || 45;
const showTriggers = process.argv.includes("--trigger");

/** Matches `SUBSCRIPTION_TIMEOUT_MS` in `@goofs/twitch/real` — the runtime's own patience. */
const ACCEPT_TIMEOUT_MS = 15_000;

function fail(message: string, hint?: string): never {
  console.error(`FAILED: ${message}`);
  if (hint) console.error(`  ${hint}`);
  process.exit(1);
}

if (!env.twitchClientId || !env.twitchClientSecret) {
  fail(
    "TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET are not set",
    "Register an app at https://dev.twitch.tv/console/apps and put both in the root .env"
  );
}

const [row] = await db
  .select()
  .from(streamers)
  .where(eq(streamers.id, env.streamerId))
  .limit(1);

if (!row) fail(`No streamer row for STREAMER_ID=${env.streamerId}`, "Start the runtime once to seed it");
if (!row.twitchAccessTokenEnc || !row.twitchUserId) {
  fail(
    `Streamer ${env.streamerId} has no stored Twitch tokens`,
    `Open ${process.env.SITE_URL ?? "http://localhost:3000"} and sign in with Twitch` +
      ` (as ${env.streamerTwitchLogin || "the dogfood login"}, so this row is the one claimed)`
  );
}

console.log(`streamer=${env.streamerId} twitchLogin=${row.twitchLogin} twitchUserId=${row.twitchUserId}`);

/* --- 1. Auth and scopes -------------------------------------------------------------------- */

const authSession = new TwitchAuthSession({
  db,
  streamerId: env.streamerId,
  clientId: env.twitchClientId,
  clientSecret: env.twitchClientSecret,
});

let session;
try {
  session = await authSession.ensure();
} catch (error) {
  fail("auth session could not be built", error instanceof Error ? error.message : String(error));
}
const uid = session.broadcasterUserId;

/**
 * Asked of Twitch *after* `ensure()` has refreshed the stored token, so this is the grant on
 * the token step 3 will actually subscribe with — not the possibly-stale one in the DB row. A
 * missing event scope here predicts exactly which subscriptions will be rejected.
 */
let grantedScopes: string[] = [];
try {
  // `asUser` so this is the broadcaster's token, not an app token (which has no scopes).
  const info = await session.apiClient.asUser(uid, (ctx) => ctx.getTokenInfo());
  grantedScopes = info.scopes ?? [];
  console.log(`token ok: login=${info.userName ?? "?"} scopes=[${grantedScopes.join(", ")}]`);
  const missing = TWITCH_SCOPES.filter((scope) => !grantedScopes.includes(scope));
  if (missing.length) {
    console.log(`  missing scope(s): ${missing.join(", ")}`);
    console.log(`  → re-run the Twitch connect flow; disconnect the app at`);
    console.log(`    https://www.twitch.tv/settings/connections first so the consent screen re-shows`);
  }
} catch (error) {
  console.log(`could not read token info: ${error instanceof Error ? error.message : String(error)}`);
}

/* --- 2. Viewer count / stream phase (Helix) ---------------------------------------------- */

// The exact call `TwitchPlatformSource.pollViewers()` makes.
try {
  const stream = await session.apiClient.streams.getStreamByUserId(uid);
  if (stream) {
    console.log(`helix /streams: LIVE — ${stream.viewers} viewer(s), "${stream.title}"`);
  } else {
    console.log(`helix /streams: offline — goof.twitch.viewers.current() would be null`);
  }
} catch (error) {
  fail("helix /streams request failed", error instanceof Error ? error.message : String(error));
}

/* --- 3. EventSub subscription acceptance ------------------------------------------------- */

/** `EventSubSubscription`, reached without importing the transitive `@twurple/eventsub-base`. */
type Subscription = ReturnType<EventSubWsListener["onStreamOnline"]>;

/**
 * `subscription.verified` is a **webhook-transport** flag — Twitch verifies a webhook with a
 * challenge callback and twurple flips it then. Over the WebSocket transport nothing ever calls
 * `_verify()`, so `verified` stays `false` on a subscription that is live and `enabled`. The
 * real signal is `onSubscriptionCreateSuccess` (with the `status` off the returned data) vs
 * `onSubscriptionCreateFailure`.
 */
type Outcome = { ok: true; status: string } | { ok: false; error: string };

interface Sub {
  /** Twitch's own subscription type name. */
  label: string;
  /** The scope this one needs, or null for the ones that need none. */
  scope: string | null;
  register: (l: EventSubWsListener) => Subscription;
}

/**
 * Mirrors `TwitchPlatformSource.subscribeAll()` — kept in step with it by hand, since that
 * method's handlers are bound to its own `emit()`. If a type is added there, add it here.
 * Handlers just report the event; the normalization those payloads get is `subscribeAll`'s job.
 */
const SUBS: Sub[] = [
  { label: "stream.online", scope: null, register: (l) => l.onStreamOnline(uid, () => seen("stream.online", "went live")) },
  { label: "stream.offline", scope: null, register: (l) => l.onStreamOffline(uid, () => seen("stream.offline", "went offline")) },
  { label: "channel.raid", scope: null, register: (l) => l.onChannelRaidTo(uid, (e) => seen("channel.raid", `${e.raidingBroadcasterName} +${e.viewers}`)) },
  { label: "channel.follow", scope: "moderator:read:followers", register: (l) => l.onChannelFollow(uid, uid, (e) => seen("channel.follow", e.userName)) },
  { label: "channel.subscribe", scope: "channel:read:subscriptions", register: (l) => l.onChannelSubscription(uid, (e) => seen("channel.subscribe", `${e.userName} t${e.tier}${e.isGift ? " (gift)" : ""}`)) },
  { label: "channel.subscription.gift", scope: "channel:read:subscriptions", register: (l) => l.onChannelSubscriptionGift(uid, (e) => seen("channel.subscription.gift", `${e.gifterName ?? "anon"} x${e.amount}`)) },
  { label: "channel.subscription.message", scope: "channel:read:subscriptions", register: (l) => l.onChannelSubscriptionMessage(uid, (e) => seen("channel.subscription.message", `${e.userName} ${e.cumulativeMonths}mo`)) },
  { label: "channel.cheer", scope: "bits:read", register: (l) => l.onChannelCheer(uid, (e) => seen("channel.cheer", `${e.userName ?? "anon"} ${e.bits} bits`)) },
];

let received = 0;
function seen(label: string, detail: string): void {
  received += 1;
  console.log(`  EVENT ${label}: ${detail}`);
}

const listener = new EventSubWsListener({ apiClient: session.apiClient });

let socketReady = false;
listener.onUserSocketConnect(() => console.log(`  socket connected`));
listener.onUserSocketReady((_u, sessionId) => {
  socketReady = true;
  console.log(`  socket ready (session ${sessionId})`);
});
listener.onUserSocketDisconnect((_u, error) =>
  console.log(`  socket disconnected${error ? `: ${error.message}` : ""}`)
);

const outcomes = new Map<Subscription, Outcome>();
listener.onSubscriptionCreateFailure((sub, error) => {
  outcomes.set(sub, { ok: false, error: error.message });
  console.log(`  reject: ${error.message}`);
});
listener.onSubscriptionCreateSuccess((sub, data) => {
  outcomes.set(sub, { ok: true, status: data.status });
});
listener.onRevoke((sub, status) => {
  outcomes.set(sub, { ok: false, error: `revoked by Twitch (${status})` });
  console.log(`  revoked: ${status}`);
});

listener.start();
const registered = SUBS.map((s) => ({ ...s, sub: s.register(listener) }));

console.log(`\nsubscribing to ${registered.length} event type(s), waiting up to ${ACCEPT_TIMEOUT_MS / 1000}s for Twitch to confirm…`);
await new Promise((resolve) => setTimeout(resolve, ACCEPT_TIMEOUT_MS));
if (!socketReady) console.log(`  WARNING: the EventSub socket never reported ready`);

let rejected = 0;
for (const { label, scope, sub } of registered) {
  const outcome = outcomes.get(sub);
  if (outcome?.ok) {
    console.log(`  ok   ${label} (${outcome.status})`);
    continue;
  }
  rejected += 1;
  const why =
    outcome?.error ??
    (scope && !grantedScopes.includes(scope)
      ? `likely missing scope ${scope}`
      : "no create/failure event within timeout");
  console.log(`  FAIL ${label} — ${why}`);
}

/* --- 4. Listen window ------------------------------------------------------------------- */

if (showTriggers) {
  console.log(`\n--trigger: a real EventSub event over the production socket needs a real action —`);
  console.log(`  stream.online/offline  start / stop the broadcast on ${row.twitchLogin}`);
  console.log(`  channel.follow         follow ${row.twitchLogin} from another account (cannot un/refollow to repeat)`);
  console.log(`  channel.cheer          cheer 1 bit in #${row.twitchLogin}`);
  console.log(`  channel.raid           raid ${row.twitchLogin} from a second channel`);
  console.log(`  channel.subscribe/…    needs a real (gift) sub on an Affiliate/Partner channel`);
  console.log(`  The Twitch CLI's \`twitch event trigger\` only reaches its own mock server, not this socket.`);
}

console.log(`\nlistening for ${listenSeconds}s — trigger something in #${row.twitchLogin} to see it decode`);
await new Promise((resolve) => setTimeout(resolve, listenSeconds * 1000));

listener.stop();

/* --- verdict --------------------------------------------------------------------------- */

if (rejected > 0) {
  fail(
    `${rejected} of ${registered.length} EventSub subscription(s) rejected`,
    "Re-run the Twitch connect flow — a scope is only granted if it was asked for at authorize time"
  );
}
console.log(
  received > 0
    ? `\nok: every subscription confirmed and ${received} event(s) decoded — the platform read path works end to end`
    : `\nINCONCLUSIVE: every subscription confirmed, but no event fired in ${listenSeconds}s. ` +
        `Re-run with --trigger and perform one of the listed actions to prove the decode path.`
);
process.exit(0);
