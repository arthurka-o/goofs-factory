/**
 * Writes acceptance tests for real descriptions through the *configured* vendor, and prints them.
 *
 * The third gap of the same shape as `triage-probe` and `scenario-probe`. Every test of the
 * tests call in `pnpm test` scripts the model's answer, because what those tests are for is the
 * code around the call — that a missing sentence is asked for once more, that no tests at all
 * stops the run, that a round cannot answer with a different file. None of that says whether a
 * real vendor writes a test file worth holding a goof to. This is how you find that out, without
 * paying for the rounds behind it.
 *
 * **What to read the output for**, in order:
 *
 * 1. **Does each case assert the thing its name claims?** The name-to-assertion binding is the
 *    one part of the whole scenario flow that nothing checks — validation matches names, and a
 *    case named after a sentence can still assert nothing. A person reading four cases catches
 *    it in seconds.
 * 2. **Is it asserting behaviour or implementation?** `state().count` is behaviour; a case that
 *    knows the goof keeps a `Map` will fail a correct rewrite, and the repair loop is allowed
 *    to rewrite.
 * 3. **What interface did it choose?** These names are what the bundle then has to provide, so
 *    a test that invents `viewerTallyByName` is fixing that into the goof.
 *
 * The mechanical columns are lint bans, imports and a count of assertions — the things a sweep
 * can honestly answer. Everything above is a person's job.
 *
 *   pnpm --filter @goofs/runtime tests-probe                          # the battery
 *   pnpm --filter @goofs/runtime tests-probe -- "<description>"       # one of your own
 *   pnpm --filter @goofs/runtime tests-probe -- --reasoning low       # the dial being measured
 *   pnpm --filter @goofs/runtime tests-probe -- --print-prompt        # free, spends nothing
 */
// Imported for its side effect: it is what anchors `.env` to the repo root.
import "../src/env";
import { BUNDLE_CONTROLS, BUNDLE_STATE, BUNDLE_TEST } from "@goofs/goof-sdk";
import {
  buildTestsPrompt,
  formatProblems,
  lintBundle,
  TESTS_REASONING,
  writeTests,
} from "@goofs/codegen";
import { formatUsage, readLlmProviderName, resolveLlmProvider, type ReasoningEffort } from "@goofs/llm";
import { env } from "../src/env";
import { loadWorkedExample } from "../src/goof/example";

/**
 * Four descriptions with different shapes of thing to assert: a counter, a pick from a pool, a
 * board the streamer writes, and one where the interesting behaviour is what happens *twice*.
 * Two are goofs that exist, so their tests can be read against a bundle rather than against
 * taste.
 */
const BATTERY: string[] = [
  "chat types !hype and a counter on the overlay goes up by one, and a button on my control" +
    " panel resets it to zero",
  "A randomly chosen viewer gets their name on stream and their messages spoken.",
  "A bingo board on stream. I write the squares, chat shouts when one happens, I mark it.",
  "Viewers type !fight to join a brawl, I press a button to run a round, and the AI narrates" +
    " who won in the voice of a boxing announcer.",
];

// Drop the pnpm `--` separator and the `--print-prompt` flag (read below); `--reasoning` is
// kept here and parsed below because it takes a value.
const args = process.argv.slice(2).filter((arg) => arg !== "--" && arg !== "--print-prompt");

if (args[0] === "--print-prompt") {
  console.log(buildTestsPrompt(args[1] ?? BATTERY[0]));
  process.exit(0);
}

let reasoning: ReasoningEffort | undefined;
const rest: string[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--reasoning") {
    const effort = args[++i];
    if (effort !== "none" && effort !== "low" && effort !== "high") {
      console.error("--reasoning needs one of: none, low, high");
      process.exit(2);
    }
    reasoning = effort;
  } else rest.push(args[i]);
}

const requested = readLlmProviderName();
const provider = resolveLlmProvider();

// Same gap `llm-probe` exists for: a key that is missing or rejected degrades to the fixture,
// which answers from a canned bank and would print a test file about nothing.
if (provider.name !== requested || !provider.real) {
  console.error(
    `FAILED: requested=${requested} resolved=${provider.name} real=${provider.real} —` +
      " writing tests against the fixture proves nothing. Check llm-probe first."
  );
  process.exit(1);
}

const example = await loadWorkedExample(env.goofsDir);
const descriptions = rest.length > 0 ? [rest.join(" ")] : BATTERY;

console.log(
  `${descriptions.length} test file${descriptions.length === 1 ? "" : "s"} against` +
    ` ${provider.name}/${provider.model} at reasoning=${reasoning ?? `${TESTS_REASONING} (default)`}` +
    ` — this is real money.\n`
);

/**
 * What a written test file may import, and nothing else.
 *
 * Not a style rule. Nothing else in the bundle has been written when this call runs, so a test
 * importing `controls.ts` for its ids is naming a file that does not exist yet — and the prompt
 * says so. A miss here is the prompt failing, which is the thing worth seeing.
 */
const ALLOWED_IMPORTS = ["@goofs/goof-sdk", `./${BUNDLE_STATE.replace(/\.ts$/, "")}`];

const totals = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0 };
let problems = 0;

for (const description of descriptions) {
  const started = Date.now();
  const written = await writeTests({
    provider,
    example,
    description,
    ...(reasoning === undefined ? {} : { reasoning }),
  });
  totals.inputTokens += written.usage.inputTokens;
  totals.outputTokens += written.usage.outputTokens;
  totals.cachedInputTokens += written.usage.cachedInputTokens ?? 0;
  totals.reasoningTokens += written.usage.reasoningTokens ?? 0;

  const source = written.tests;
  const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  const stray = imports.filter((from) => !ALLOWED_IMPORTS.includes(from));
  // The same bans the bundle gets. A test that reaches for `Math.random` is a test that
  // sometimes passes on broken code, which is worse than no test at all.
  const lint = lintBundle({ [BUNDLE_TEST]: source });
  const cases = [...source.matchAll(/^\s*name:\s*["'`]/gm)].length;
  const assertions = [...source.matchAll(/test\.assert(Equal)?\(/g)].length;
  // Phase 2 watchability: beats are the live-replay pause unit, `demonstrates` maps a case to
  // a sentence. Neither changes an assertion — read whether the vendor placed them sensibly.
  const beats = [...source.matchAll(/\.beat\s*\(/g)].length;
  const demonstrates = [...source.matchAll(/demonstrates:\s*\d/g)].length;
  // The prompt asks for the first case to be the headline take — the signature moment with two
  // or more beats, never the empty-state check. Count beats inside the first case only.
  const nameStarts = [...source.matchAll(/^\s*name:\s*["'`]/gm)].map((m) => m.index ?? 0);
  const firstCaseSrc =
    nameStarts.length === 0
      ? ""
      : source.slice(nameStarts[0], nameStarts[1] ?? source.length);
  const headlineBeats = [...firstCaseSrc.matchAll(/\.beat\s*\(/g)].length;

  console.log(JSON.stringify(description.slice(0, 78)));
  console.log(
    `  ${cases} cases, ${assertions} assertions, ${beats} beats (${headlineBeats} in case 1),` +
      ` ${demonstrates} demonstrates tags, ${source.split("\n").length} lines,` +
      ` ${Date.now() - started}ms, ${formatUsage(written.usage)}`
  );
  console.log(
    `  pins draws with test.random: ${source.includes("test.random") ? "yes" : "no"}` +
      `   controls pressed: ${[...new Set([...source.matchAll(/press\(\s*["']([^"']+)["']/g)].map((m) => m[1]))].join(", ") || "none"}`
  );
  if (stray.length > 0) {
    problems += stray.length;
    console.log(`  IMPORTS NOTHING HAS WRITTEN YET: ${stray.join(", ")} (see ${BUNDLE_CONTROLS})`);
  }
  if (lint.length > 0) {
    problems += lint.length;
    for (const line of formatProblems(lint)) console.log(`  BANNED: ${line}`);
  }
  if (assertions === 0) {
    problems++;
    console.log("  ASSERTS NOTHING — a green suite that means nothing is the failure mode");
  }
  if (cases > 0 && headlineBeats < 2) {
    problems++;
    console.log(
      "  NO HEADLINE TAKE — case 1 has under two beats; the streamer opens the panel on a" +
        " situation that is not the one the goof is for"
    );
  }
  console.log();
  console.log(source.split("\n").map((line) => `    ${line}`).join("\n"));
  console.log();
}

console.log(
  `${formatUsage(totals)} across ${descriptions.length},` +
    ` ${problems} mechanical problem${problems === 1 ? "" : "s"}.` +
    " Read the files — the columns cannot tell you whether a case asserts its own name."
);
