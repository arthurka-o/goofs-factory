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
import { TwitchChatSource } from "../src/chatSource/twitch";
import { dropSep, fail } from "./lib/cli";
import { assertGrant, preflight, readGrant, resolveSession } from "./lib/twitch";

/** See `dropSep` — positional args first, the `--send` flag checked separately. */
const positional = dropSep(process.argv.slice(2));
const listenSeconds = Number(positional[0]) || 30;
const alsoSend = process.argv.includes("--send");

const row = await preflight();

const { auth, session } = await resolveSession();

// The grant before the connection: a scope this token does not carry is the difference between
// "the channel was quiet" and "chat could never have arrived", and only one of those is a
// channel problem.
assertGrant(await readGrant(session));

const source = new TwitchChatSource(auth);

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
