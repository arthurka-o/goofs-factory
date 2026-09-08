/**
 * Connects to real Twitch chat with the stored credentials and reports what actually happened.
 *
 * The counterpart of `llm-probe` and `tts-probe`, and it exists for a sharper version of their
 * reason. Those vendors degrade quietly to a fixture; Twitch degrades to *silence that looks
 * like an idle channel*. A wrong scope, an expired grant and a chat nobody has typed in yet all
 * present as zero messages, so the only honest check is to connect for real, confirm Twitch
 * accepted the subscription, and say which of those three it is.
 *
 * Read-only unless asked: it listens, and only sends if `--send` is passed, because the write
 * path puts text in a real channel that real viewers can see.
 *
 *   pnpm --filter @goofs/runtime twitch-probe -- [seconds] [--send]
 */
import { eq } from "drizzle-orm";
import { streamers, decryptToken } from "@goofs/db";
// Also imported for its side effect: it is what anchors `.env` to the repo root.
import { env } from "../src/env";
import { db } from "../src/db";
import { TwitchAuthSession } from "@goofs/twitch/real";
import { TWITCH_SCOPES, TwitchChatSource } from "../src/chatSource/twitch";

/**
 * `pnpm run <script> -- 60` forwards the `--` separator itself in argv rather than consuming it,
 * so positional args cannot be read by fixed index. Drop the separator and every flag, and the
 * first thing left is the duration.
 */
const args = process.argv.slice(2).filter((arg) => arg !== "--" && !arg.startsWith("--"));
const listenSeconds = Number(args[0]) || 30;
const alsoSend = process.argv.includes("--send");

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

/**
 * Asked of Twitch rather than of our own records, because the grant is Twitch's opinion and
 * ours is a cache of it. This is also the only place the scope list in `apps/web`'s connect
 * route is checked against the one the chat source needs — they are two copies in two
 * separately deployed apps, and this is where a drift between them becomes visible.
 */
const validateRes = await fetch("https://id.twitch.tv/oauth2/validate", {
  headers: { authorization: `OAuth ${decryptToken(row.twitchAccessTokenEnc)}` },
});

if (validateRes.ok) {
  const info = (await validateRes.json()) as { login: string; scopes: string[]; expires_in: number };
  const missing = TWITCH_SCOPES.filter((scope) => !info.scopes.includes(scope));
  console.log(
    `token ok: login=${info.login} expires_in=${info.expires_in}s scopes=[${info.scopes.join(", ")}]`
  );
  if (missing.length) {
    fail(
      `token is missing required scope(s): ${missing.join(", ")}`,
      "Re-run the connect flow — Twitch only grants scopes that were asked for at authorize time"
    );
  }
} else {
  // Not fatal on its own: an expired access token is exactly what the refresh at connect fixes.
  console.log(`token expired or invalid (${validateRes.status}) — expecting the refresh to recover it`);
}

const source = new TwitchChatSource(
  new TwitchAuthSession({
    db,
    streamerId: env.streamerId,
    clientId: env.twitchClientId,
    clientSecret: env.twitchClientSecret,
  })
);

const connectStarted = Date.now();
try {
  await source.connect();
} catch (error) {
  fail(
    `connect() rejected after ${Date.now() - connectStarted}ms`,
    error instanceof Error ? error.message : String(error)
  );
}
console.log(`subscription confirmed by Twitch in ${Date.now() - connectStarted}ms`);

let received = 0;
source.onMessage((msg) => {
  received += 1;
  console.log(`  [${msg.source.id}] ${msg.displayName}: ${msg.text}`);
});

if (alsoSend) {
  const text = `goofs-factory probe ${new Date().toISOString()}`;
  try {
    await source.sendMessage(text);
    console.log(`send ok: posted ${JSON.stringify(text)} to #${row.twitchLogin}`);
  } catch (error) {
    fail("sendMessage rejected", error instanceof Error ? error.message : String(error));
  }
}

console.log(`listening for ${listenSeconds}s — type in #${row.twitchLogin} to see messages arrive`);
await new Promise((resolve) => setTimeout(resolve, listenSeconds * 1000));

source.disconnect();

// Zero messages is not a failure — it is an unproven read path, and saying so is the point.
// The subscription being confirmed above is what separates "nobody talked" from "broken".
console.log(
  received > 0
    ? `ok: received ${received} message(s) — the live read path works end to end`
    : `INCONCLUSIVE: subscription is live but no message arrived in ${listenSeconds}s. ` +
        `Send one in #${row.twitchLogin} and re-run to prove the read path.`
);
process.exit(0);
