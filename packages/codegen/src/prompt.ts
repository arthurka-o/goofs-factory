import {
  BUNDLE_CAPABILITIES,
  BUNDLE_CONTROLS,
  BUNDLE_ENTRY,
  BUNDLE_STATE,
  BUNDLE_TEST,
  BUNDLE_VIEW,
  type GoofBundleFiles,
} from "@goofs/goof-sdk";
import type { PlatformId } from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import { contractSurface, testingSurface } from "./surface";
import { renderSdkIndex } from "./tools";
import { CONTRACT_FILE, contractModuleSource } from "./typecheck";
import { formatValidationProblems, type ValidationProblem } from "./validate";

/**
 * What the model is told, and why it is told in this order.
 *
 * The system half is byte-identical for every generation and every repair round of every
 * goof, so a vendor's prompt cache sees the same prefix each time and only the description or
 * the failing bundle is new. That is worth more than it looks: a repair loop runs the same
 * ~12k tokens of contract three or four times per goof.
 *
 * Two of the four sections are *derived* rather than written — the platform surface comes out
 * of the packages themselves and the worked example is a real bundle read off disk — so the
 * prompt cannot describe a contract that no longer exists.
 */

export interface WorkedExample {
  /** Plain language, the way a streamer would ask for it. */
  description: string;
  files: GoofBundleFiles;
}

/**
 * The judgement that has no type to live in.
 *
 * Everything here is either mechanically enforced somewhere (and repeated so the model does
 * not have to discover it through a failed round) or a decision recorded in the docs and the
 * two hand-written bundles. Nothing here is speculation about what models get wrong: the
 * Implementation Plan asks for this section to be *derived from bundles that actually went
 * wrong*, and none have gone wrong yet because none have been generated. This is the
 * pre-evidence version and should be rewritten against real failures once the request log
 * has some, rather than grown by guessing.
 */
const AUTHORING_RULES = `
## How a goof is written

**Everything you may do arrives as \`goof\`.** The context object is passed into \`start\`.
Never import the platform, never reach for a global, never open your own door to the network
or the disk. The only imports allowed anywhere in a bundle are \`@goofs/goof-sdk\`,
\`@goofs/overlay-primitives\`, and the bundle's own files by relative path with no extension.

**Declare exactly what you reach for.** \`capabilities.ts\` lists the capabilities \`logic.ts\`
actually uses, and nothing it does not. An empty array is a real declaration and the right one
for a goof that touches nothing external. \`chat:send\` posts into the channel under the
streamer's own account, where viewers cannot tell it from something they typed — only declare
it when talking in the streamer's name is the point of the goof, not as a way to announce
something the overlay already shows.

**State is the whole input to the overlay.** Publish what the view renders and nothing else —
no audio urls, no \`speaking\` flags, no derived values the view can compute. \`publish\`
replaces each top-level key you pass, so publish a whole array to change one element of it.
Publish only from a handler, never from \`start\` itself: \`start\` re-runs on every restart,
a goof keeps what it knows across one, and a startup publish that resets the goof is rejected
at validation. Clearing is a control the streamer presses.

**Controls are published, and re-published.** Declare them at startup, then declare the whole
list again whenever what the panel should show has changed — that is normal, not exceptional.
A board's marks and labels live in the declaration itself.

**When the goof owns the truth a control edits, write it back** with \`controls.set\`.
A text field that edits something the goof also changes by other means goes stale otherwise:
the field keeps showing what the streamer last typed while the goof says something else.

**Mark a control \`polled\` when you read it on demand instead of subscribing.** The two are
both correct and mean different things. A control whose effect belongs to the *next* action is
read when that action happens: a picture's URL and a fade duration are read inside the button
handler that shows the picture, because the streamer's latest setting should apply to the next
show and reacting at change time would fire the wrong thing. A control whose effect *is* the
change is subscribed, as a board is when it resizes as the streamer drags. A subscribed
control says nothing; a pulled one must carry \`polled: true\`, and the panel warns a streamer
*"Nothing is listening"* for a pulled control otherwise — a red error on a control that works.

**Give a control a \`group\` when it operates the goof rather than configures it.** The panel
puts grouped controls on the desk next to the action; an ungrouped text field reads as config
and lands in the rail with the OBS url.

**Ship empty, and declare the pen.** If the content is the joke — the squares on a board, the
questions in a quiz — the streamer writes it, so a control they write it *with* is part of the
goof and not an extra. Shipping empty without one is a goof nobody can use. Do not fill the
content in with stock text, and do not let placeholder labels stand in for the editor. What the
platform owes them is that whatever they write survives a restart, which it does, because it is
state.

**Audio belongs to the platform.** Ask for text to be spoken as a named speaker and bind the
matching component in the view to the same name. Voice names are roles you invent —
\`"narrator"\`, \`"villain"\` — that the streamer binds to a real voice; never a vendor's
voice id. A \`speak\` call resolves when the line is *dispatched* and may legitimately be
dropped when every channel is busy, so never treat it as proof anyone heard it. Pass
\`{ await: true }\` only where the next line must not start until this one ends, as in a cast
reading a script.

**Ask a model for a shape when the answer is used, not spoken.** \`llm.generateObject\` with a
descriptor returns typed data; \`llm.complete\` is for when the text itself is the product.
Never prompt for JSON in prose and parse it yourself.

**Nothing is guaranteed to be there.** \`pool.pickRandom\` returns null on an empty pool, which
is the ordinary state of a goof nobody has opted into yet — not an error. Handle it and say so
through \`goof.log\`.

**Views render through the primitives.** Compose \`Stage\`, \`Anchor\` and the component
vocabulary. Position with anchors, never coordinates. Every colour, size, space and duration is
a token reference — a raw hex value or a pixel literal is how a design system dies, and it is
rejected at validation. Return \`null\` when there is nothing to show; the overlay is
transparent and sits on top of the streamer's scene.

**Dice and clocks come from \`goof\`.** \`goof.random()\` and \`goof.now()\` replace
\`Math.random\`, \`Date.now\` and \`new Date()\`, so that the tests you write can seed the
sequence and hold the clock still instead of asserting something that only usually holds. A view
has neither: it renders what its state carries. All three are rejected at validation.

**Chat is filtered before you see it.** Do not filter it again.

**Tests come first, and the code does not get to edit them.** \`${BUNDLE_TEST}\` drives a
goof the way the streamer and chat do — press a control, post a message, read the published
state — and it runs before the goof is kept. Everything else that checks a bundle is static,
and a goof that does the wrong thing correctly passes all of it: a board that cannot be marked
typechecks fine.

It is written from the streamer's approved sentences *before* any implementation exists, which
is the only thing that stops a test from being written to agree with the code beside it. A case
is named as the sentence it asserts and asserts what the overlay would show. Draws are pinned
with \`test.random\` whenever the outcome depends on chance — an assertion that is only
usually true is worse than none, because it can pass on a rerun of code that is still broken.
`.trim();

const fileContract = (platforms: readonly PlatformId[]) => `
## What you produce

A bundle of files. Exact names, exact exports:

| file | exports |
|---|---|
| \`${BUNDLE_STATE}\` | \`State\` (a type) and \`initialState: State\` |
| \`${BUNDLE_CONTROLS}\` | \`controls: ControlDescriptor[]\` — the first declaration, before the goof runs |
| \`${BUNDLE_ENTRY}\` | a **default** export \`start(goof: GoofContext<State>)\`, optionally returning a cleanup function |
| \`${BUNDLE_CAPABILITIES}\` | \`capabilities: GoofCapabilityManifest\` |
| \`${BUNDLE_VIEW}\` | a **default** export \`View({ state, controls }: GoofViewProps<State>)\` — optional |
| \`${BUNDLE_TEST}\` | a **default** export \`GoofTestCase<State>[]\` — the acceptance criteria, written first and by its own call |

\`${BUNDLE_VIEW}\` is optional: a goof with no overlay presence is legitimate, and the overlay
renders nothing for it. Omit it by answering with an empty string.

\`${BUNDLE_TEST}\` is not written by the call that writes the code, and is not part of that
answer. It comes first, from the sentences the streamer approved, and the implementation is
written to satisfy it. The request below says which of the two you are answering.

The platform compiles this module against your bundle. You do not write it and cannot change
it, but every error it reports is yours to fix:

\`\`\`ts
// ${CONTRACT_FILE}
${contractModuleSource(true, true, platforms).trim()}
\`\`\`
`.trim();

function renderBundle(files: GoofBundleFiles): string {
  return Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, contents]) => `\`\`\`ts\n// ${path}\n${contents.trim()}\n\`\`\``)
    .join("\n\n");
}

/**
 * Which call is being built. The system prompt carries the platform surface always; what
 * varies is whether the `testing.d.ts` surface (which is only meaningful to a call that
 * writes or rewrites `logic.test.ts`) and the worked example (which is the strongest signal
 * in the prompt and only worth including on the calls that need a teacher) are inlined.
 *
 * - `bundle` — a generation round or a repair round. Writes the five implementation files.
 *   Does NOT include the test surface (this call cannot edit the tests and never sees them
 *   as its own output) and does NOT include the worked example (this is round 1+ of a
 *   generation that already had its teaching moment).
 * - `bundleFirst` — round 0 of a generation. Same as `bundle`, but includes the worked
 *   example because this is the call the model learns the shape of a bundle from.
 * - `tests` / `reviseTests` — a call that writes or rewrites `logic.test.ts`. Includes the
 *   test surface (the model has to know what `GoofTestCase` and `test.setViewers` and the
 *   rest look like) and the worked example (tests are written against the same shape the
 *   bundle call is).
 */
export type CallShape = "bundle" | "bundleFirst" | "tests" | "reviseTests";

/**
 * The system prompt: role, rules, the platform's real type surface, and one bundle that
 * works.
 *
 * The worked example is an argument passed in rather than a constant read off disk, because
 * *which* example is shown is a real decision with a real cost — it is the strongest signal in
 * the prompt, and a goof generated beside spotlight will look like spotlight. It also has to
 * stay a decision: once definitions live in a library, the example worth showing is one near
 * what was asked for, not whichever bundle happened to be checked into the repo.
 */
/**
 * The block that states which platform namespace(s) this goof may reach, and the exact
 * signature to write. Empty for a goof that picked no platform — the neutral core is the whole
 * of what it gets, and `GoofContext<State>` is already the signature the file contract names.
 */
function renderPlatformNote(platforms: readonly PlatformId[]): string {
  if (!platforms.includes("twitch")) return "";
  return `
## This goof targets Twitch

The surface above includes \`goof.twitch\` — viewer count, stream lifecycle, and channel events
(raid, follow, sub, gift, resub, cheer). Because this goof picked Twitch:

- Write \`${BUNDLE_ENTRY}\` as \`export default function start(goof: GoofContext<State, "twitch">)\`.
- Write \`${BUNDLE_TEST}\` as \`GoofTestCase<State, "twitch">[]\`.
- \`goof.twitch\` degrades to a logged no-op until the streamer finishes connecting Twitch, so
  never guard for it — just use it.
- \`goof.twitch.viewers\` is a raw number: \`current()\` and \`onChange\`. "When the count
  crosses N" is your own \`>=\` against a \`number\` control's value — recompute it on
  \`viewers.onChange\` *and* on that control changing, so dragging the threshold live re-checks.
`.trim();
}

export function buildSystemPrompt(
  example: WorkedExample,
  platforms: readonly PlatformId[] = [],
  callShape: CallShape = "bundle"
): string {
  const platformNote = renderPlatformNote(platforms);
  // **Every call shape gets the worked example.** v2's `callShape: "bundle"` (a
  // repair round) used to omit it on the grounds that round one had its teaching
  // moment — but a repair round that fails to converge is teaching nothing, and
  // the model on round two was working from a memory of round one rather than
  // from a reference. Re-restoring it is a v2 regression fix: the example is
  // the strongest signal in the prompt and the cost of including it on every
  // call is one prefix-cache miss per repair loop rather than a worse repair.
  const includeWorkedExample = true;
  const includeTesting = callShape === "tests" || callShape === "reviseTests";
  // **The SDK index** is included on every call shape, not just cold calls. Including
  // it on `bundle` too costs nothing on the wire (the prefix cache already carries the
  // bytes from round 0), and it makes the platform-block prefix identical across shapes
  // — the property tests assert on. The only saving from excluding it would be on the
  // very first call, and that's `bundleFirst`, which still includes it.
  const includeSdkIndex = true;
  return `
You write **goofs**: small interactive bits that run on a live Twitch stream. A streamer
describes what they want in their own words and you produce the code for it.

A goof is not an app. It runs beside a stream the streamer is already busy running, so it is
operated from a control panel with a few controls on it, it shows what it needs to on a
transparent overlay, and it keeps whatever it knows across a restart without being asked.

${fileContract(platforms)}

${AUTHORING_RULES}

## The platform

Everything below is the real type surface of the two packages a bundle may import. It is
generated from those packages, so it is what is actually there.

\`\`\`ts
${contractSurface({ platforms })}
\`\`\`
${platformNote === "" ? "" : `\n${platformNote}\n`}

If you need a JSDoc comment, an overload signature, or a precise return type that the surface
above does not expose, ask for it through the tool: \`lookup("chat.onMessage")\` or
\`lookup("Pool")\` or \`lookup("Stage")\` — one tool covers methods, types, and overlay
components. Reach for it when you would otherwise be guessing, and not before — every
call costs tokens, so fetch only what you will actually use.${
    includeSdkIndex
      ? `

${renderSdkIndex()}`
      : ""
  }

When you have everything you need, call \`submit_answer\` once with the answer — its
arguments are the answer itself, validated against the schema. Do not narrate your answer
in prose; the tool call is the answer.${
    includeTesting
      ? `
## The testing surface

\`${BUNDLE_TEST}\` is written against this:

\`\`\`ts
${testingSurface().trim()}
\`\`\`
`
      : ""
  }${
    includeWorkedExample
      ? `
## A complete bundle

Asked for: "${example.description}"

${renderBundle(example.files)}
`
      : ""
  }
`.trim();
}

/**
 * The sentences the streamer approved, on their way to every call that answers to them.
 *
 * This is the description with its ambiguity already resolved — by a draft the streamer read,
 * corrected, and agreed to. Where the two disagree the sentences win, because they are the
 * half that a person actually looked at.
 *
 * **Each one becomes the name of the case that asserts it**, verbatim, and that binding is now
 * made by the call that writes the tests rather than by the one that writes the code. That is
 * the whole of plain-language failure reporting: a failing round reports *"Rerolling before
 * anyone has joined does nothing"* rather than an assertion diff, so the streamer can restate
 * the sentence that broke instead of reading a compiler at someone who cannot act on it.
 */
function renderScenarios(scenarios: Scenario[]): string {
  return `
## What it must do

The streamer was shown these sentences and approved them. They are what this goof is, and they
are more specific than the description above — where the two disagree, follow the sentences.

${scenarios.map((scenario) => `- ${scenario.text}`).join("\n")}
`.trim();
}

/**
 * The licence for talking in the streamer's name, stated to the call that declares it.
 *
 * Bundle-only: `capabilities.ts` is where this is decided, and validation checks the same fact
 * against the same sentences afterwards.
 */
function renderOutwardRule(scenarios: Scenario[]): string {
  return scenarios.some((scenario) => scenario.outward)
    ? "One of those sentences has the goof posting in the streamer's own chat, so this bundle" +
        " declares `chat:send` and the sentence is the licence for it."
    : "None of those sentences has the goof posting in the streamer's own chat, so this bundle" +
        " **must not declare `chat:send`**. Posting under their account is something the" +
        " streamer agreed to sentence by sentence, and they have not agreed to it here.";
}

/**
 * The user turn for the call that writes `logic.test.ts`, and nothing else.
 *
 * **The tests are written before the implementation exists**, which is the entire point: a
 * model writing both in one answer writes tests that pass its own code, so a misread sentence
 * is misread identically in both files and the suite goes green on the wrong goof. Asked for
 * separately, the test file is written against the sentences alone and there is no
 * implementation for it to agree with.
 *
 * It runs on the same system prompt as a generation round — the contract, the rules and the
 * worked example are as much what a test is written against as what code is, and that surface is
 * derived from the packages rather than transcribed. It does **not** share the rounds' prefix
 * cache — the vendor SDK injects the JSON schema as the first system message, so each call shape
 * has its own leading bytes and its own entry — and that is measurably not worth minding: this
 * call hits ~100% of its *own* prefix on the second generation. See the note on `writeTests`.
 *
 * The consequence worth stating out loud is that **the tests fix the interface**. Whatever
 * `State` fields the assertions read and whatever control ids they press are what the bundle
 * has to provide, so this call is choosing names for code that does not exist yet. That is a
 * feature — it is the same direction of causation as a person writing a test first — but it is
 * why the prompt below spends words on plain names and on not reaching for files that are not
 * written yet.
 */
export function buildTestsPrompt(
  description: string,
  scenarios: Scenario[] = [],
  platforms: readonly PlatformId[] = []
): string {
  return `
Write \`${BUNDLE_TEST}\` for this goof, and nothing else. The implementation does not exist
yet: you are writing what it will have to satisfy, and it will be written against your file.

"${description.trim()}"
${scenarios.length === 0 ? "" : `\n${renderScenarios(scenarios)}\n`}
## The file

A **default** export of \`GoofTestCase<State${
    platforms.includes("twitch") ? ', "twitch"' : ""
  }>[]\`. It may import exactly two things:

\`\`\`ts
import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";
\`\`\`

Nothing else in the bundle has been written, so never import \`${BUNDLE_CONTROLS}\` or any
other file of it. Write control ids as plain string literals.

## You are choosing the interface, not guessing it

The bundle is written afterwards, with this file in front of it, and has to match: every
\`State\` field your assertions read and every control id you press is something the code must
then provide. So use plain, obvious names and use them consistently — \`selected\`,
\`entries\`, \`"reroll"\`, \`"clear"\` — and assert on state the overlay would actually
render rather than on anything you imagine the implementation keeping internally.
${
  scenarios.length === 0
    ? ""
    : `
## One case per sentence

Write a case for each approved sentence, in that order, and **name it with that sentence
exactly**, character for character. A failing case is reported to the streamer by its name, so
a paraphrase is a failure nobody can trace back to what they agreed to. Extra cases after them
are welcome.
`
}
## What a case may do

Drive the goof from outside, exactly as the streamer and chat do — \`press\`, \`say\`,
\`advance\` — and assert what the platform observed: \`state()\`, \`spoken()\`,
\`pool()\`, \`controls()\`, \`logs()\`. Never reach inside the implementation; the repair
loop is free to rewrite it and a test that knows how it works will fail a correct rewrite.
${
  platforms.includes("twitch")
    ? "- This goof targets Twitch, so the test handle also has `test.setViewers(n)`, " +
      "`test.raid({ from, viewers })`, `test.follow()`, `test.sub()`, `test.resub()`, " +
      "`test.gift()`, `test.cheer({ bits })`, `test.streamOnline()`, `test.streamOffline()` — " +
      "each async and settling like `say()`. Drive a viewer-count crossing with `setViewers`.\n"
    : ""
}

- **Pin every draw** with \`test.random\` when the outcome depends on chance. A test that is
  only usually true is worse than none: it can pass by luck on code that is broken.
- **\`test.advance\` moves \`goof.now()\` and fires the timers that come due** — a
  \`setTimeout\` the goof set does run when the test advances past it, so a goof whose
  behaviour is a delay *is* assertable. Give it a real deadline, not a sleep: advance just
  short of it and assert the state is unchanged, then advance the rest and assert it changed.
  Nothing fires on its own, so a case never waits out a real delay. \`Date\` and
  \`setImmediate\` are not faked — express a delay as a \`setTimeout\` and read the clock
  through \`goof.now()\`.
- **Assert what was asked for and stop there.** A case that also pins down *how* it is done
  fails an implementation that is right.
- If something asked for cannot be observed through the handle above, assert the closest thing
  that can be and say so in the assertion message.

${renderWatchableGuidance(scenarios.length > 0)}
`.trim();
}

/**
 * The instruction that makes a case *watchable*, not just correct.
 *
 * A goof's `logic.test.ts` is replayed against the live instance as a **take** — the streamer
 * watches each situation on the real overlay (`docs/Rehearsal.md`). A case written only for CI
 * is a bad take: a burst is two hundred silent `say()`s, a cooldown jumps the clock with
 * nothing to see. Two cheap markers fix that without touching a single assertion:
 *
 * - `test.beat("…")` — a no-op in CI, a pause point on a live replay. The take stops here so the
 *   human can look, and everything between two beats runs straight through.
 * - `demonstrates: <n>` on the case object — which approved sentence this case is the watchable
 *   demo of, so the panel can group it.
 *
 * Kept out of the "what a case may do" list because it is not about what to assert; it is a
 * separate pass over cases that already assert the right thing.
 *
 * It also decides **order and prominence**. The streamer opens the panel and sees a list of
 * takes; the first one is the one they play. If that is the empty-pool case they are watching
 * nothing happen to decide whether to go live. So the first case is the *headline* — the
 * signature moment start to finish, with the beats to pace it — and the empty/repeat/restart
 * cases are lean and last. The panel reads the beat count back off each case to tell a show
 * from a check (`apps/runtime/src/goof/manager.ts` → `rehearsalState`).
 */
function renderWatchableGuidance(hasScenarios: boolean): string {
  return `
## Make the cases watchable

Each case is also replayed live, one step at a time, while the streamer watches the overlay. A
case written only for CI is a bad take — a burst is two hundred silent \`say()\`s, an edge case
is a blank overlay. These rules change nothing about what a case asserts:

- **The first case is the headline take.** ${
    hasScenarios
      ? "The first approved sentence is the goof's signature moment, so"
      : "Open with the goof's signature moment:"
  } play it start to finish — someone joins, the thing fires, the payoff lands on the overlay —
  with **two or more \`await test.beat("what just became true")\`** markers where the overlay
  reaches something worth looking at. It is the case a streamer plays to decide whether to go
  live, and it is never the empty-state case.
- **\`await test.beat("…")\`** elsewhere — a labelled pause point: *"three viewers have joined"*,
  *"the winner is on screen"*, *"the board is back to empty"*. A live replay pauses on each beat;
  a case with none pauses on every single action, which is wrong for anything that repeats.
- **Let loops run between beats.** If a case joins twenty viewers or jumps a cooldown, do the
  mechanical part in a plain loop with a beat before and after — not a beat per iteration.
- **The empty / repeat / restart cases are checks, not shows.** Keep them short — assert what
  they must and stop, no beat or one — and put them last, after the behaviour cases.
${
  hasScenarios
    ? `- **\`demonstrates: <n>\`** on the case object — the 1-based number of the approved sentence
  above that this case is the watchable demonstration of. Set it on each one-sentence case; omit
  it on an extra case that pins a detail nobody asked to watch.`
    : ""
}
`.trim();
}

/**
 * The tests as the call that writes the code sees them: input, not output.
 *
 * **A round cannot edit this file and cannot answer with it** — the answer schema has no field
 * for it, so the rule is structural rather than an instruction to be talked out of. That is the
 * rule the whole tests-first change rests on: a model told "your test failed" will otherwise
 * weaken the test, which is the same defect arriving through a different door.
 */
function renderFixedTests(tests: string): string {
  return `
## The tests it has to pass

\`${BUNDLE_TEST}\` is already written. It was written from what is asked for above, before any
implementation existed, so it is what "correct" means here, and it is **not yours to change**:
it is not part of your answer, and the platform adds it to your bundle exactly as it stands.

Read it as the interface you have to provide — every \`State\` field it touches and every
control id it presses has to exist, with that name.

\`\`\`ts
// ${BUNDLE_TEST}
${tests.trim()}
\`\`\`
`.trim();
}

/** The user turn for a first attempt: the description, what was approved, and the tests. */
export function buildGenerationPrompt(
  description: string,
  scenarios: Scenario[] = [],
  tests = ""
): string {
  const sections = [`Write the bundle for this goof.\n\n"${description.trim()}"`];
  // **Answer-mode instruction at the start of the turn**, before scenarios or
  // tests. A model with a wide user turn (5+ drafted scenarios + a 7k+ char
  // tests file) reads a long stream of input; a closing instruction alone
  // gets buried, and the model narrates its reasoning through thousands of
  // lines without ever calling `submit_answer`. Putting the directive
  // first means the model reads it before getting into the detail — by the
  // time it has worked through every test case, the instruction is the
  // first thing it saw, not the last.
  sections.push(
    "When you have the full bundle, **call `submit_answer` once with the entire bundle as the" +
      " arguments — every file, in the schema**. The tool call *is* the answer; the SDK" +
      " validates the arguments against the schema before anything reaches the platform." +
      " Do not narrate the bundle in prose or summarise it before submitting; the tool call" +
      " is the only place a valid answer can land."
  );
  if (scenarios.length > 0) {
    sections.push(renderScenarios(scenarios), renderOutwardRule(scenarios));
  }
  if (tests.trim().length > 0) sections.push(renderFixedTests(tests));
  return sections.join("\n\n");
}

/**
 * The user turn for a repair round.
 *
 * The whole bundle goes back rather than a diff or the failing file alone: the files are one
 * unit and most real failures are a disagreement *between* two of them, so a model shown only
 * `logic.ts` will fix the symptom there rather than the state type that caused it.
 *
 * The tests go back too, and separately — as the thing to satisfy rather than as one of the
 * files on the table. A round shown its failing test file among its own sources will edit the
 * test.
 */
export function buildRepairPrompt(
  description: string,
  files: GoofBundleFiles,
  problems: ValidationProblem[],
  scenarios: Scenario[] = [],
  tests = ""
): string {
  const sections = [
    `The bundle you wrote for this goof does not pass validation.\n\n"${description.trim()}"`,
    // Answer-mode instruction at the start, for the same reason as
    // `buildGenerationPrompt`: a repair round's user turn is even wider
    // (current bundle files + tests + problems list + scenarios) and the
    // instruction has to come before the model gets into the detail.
    "When you have the full bundle, **call `submit_answer` once with the entire bundle as the" +
      " arguments — every file, in the schema**. The tool call *is* the answer; the SDK" +
      " validates the arguments against the schema before anything reaches the platform." +
      " Do not narrate the bundle in prose or summarise it before submitting; the tool call" +
      " is the only place a valid answer can land.",
  ];
  if (scenarios.length > 0) {
    sections.push(renderScenarios(scenarios), renderOutwardRule(scenarios));
  }
  if (tests.trim().length > 0) sections.push(renderFixedTests(tests));
  sections.push(
    renderBundle(withoutTests(files)),
    `## Problems\n\n${formatValidationProblems(problems)
      .map((line) => `- ${line}`)
      .join("\n")}`,
    "Fix the cause rather than the symptom, and answer with the complete bundle again — every" +
      " file, including the ones you did not change."
  );
  return sections.join("\n\n");
}

/**
 * The test file is shown once, above, as fixed input. Showing it again among the sources the
 * round is being asked to change is an invitation to rewrite it — and with the edit tool that
 * invitation is the whole risk, because `edit_file` has no `logic.test.ts` to accept. It is
 * still shown, because a round that has to fix a failing test needs to read the failing test.
 */
function withoutTests(files: GoofBundleFiles): GoofBundleFiles {
  const { [BUNDLE_TEST]: _tests, ...rest } = files;
  return rest;
}

/**
 * The user turn for a repair round in its **v2 shape**: the model changes what is wrong with
 * `edit_file` rather than answering with five whole files again.
 *
 * Same content as {@link buildRepairPrompt} — the same bundle, the same problems, the same
 * fixed tests — with three differences, and each one is doing work:
 *
 * 1. **The answer instruction is at the top**, before the detail, for the same reason it is
 *    in every other prompt here: a repair round's user turn is the widest one there is, and
 *    the instruction has to land before the model is deep in someone else's code.
 * 2. **It says the files are already there.** They are — the harness is holding a working copy
 *    seeded from the previous round. A model told to "submit the complete bundle" against a
 *    bundle it has not been given will ask for it.
 * 3. **It says the test file is not editable**, because the tool will refuse it and a model
 *    that finds out from an error spends a step on it.
 *
 * The closing instruction is the one that matters most, and it is a reversal: **change only
 * what the problem names.** The old prompt said the opposite — "answer with the complete
 * bundle again, every file, including the ones you did not change" — which is an instruction
 * to rewrite five files to fix one line, and a round that followed it re-emitted a `view.tsx`
 * it had no reason to touch and broke it.
 */
export function buildEditRepairPrompt(
  description: string,
  files: GoofBundleFiles,
  problems: ValidationProblem[],
  scenarios: Scenario[] = [],
  tests = ""
): string {
  const sections = [
    `The bundle you wrote for this goof does not pass validation.\n\n"${description.trim()}"`,
    "**The files are already here, and they are right except for what the problems name.**" +
      " Change them with `edit_file` — one call per change, giving the exact text as it is" +
      " now — and when you are done call `submit_answer` with the `caveats` field and nothing" +
      " else. The files you leave behind *are* the answer; there is nowhere to send them.",
    "**Change only what the problem is about.** A file that is not named in a problem, and is" +
      " not part of the fix, must come out of this round byte-for-byte identical. You are not" +
      " rewriting the bundle, you are repairing it.",
    "`logic.test.ts` is not editable and cannot be made so. The acceptance tests were fixed" +
      " before this round, and a failing test is not fixed by rewriting it — fix the code the" +
      " test is complaining about.",
  ];
  if (scenarios.length > 0) {
    sections.push(renderScenarios(scenarios), renderOutwardRule(scenarios));
  }
  if (tests.trim().length > 0) sections.push(renderFixedTests(tests));
  sections.push(
    renderBundle(withoutTests(files)),
    `## Problems\n\n${formatValidationProblems(problems)
      .map((line) => `- ${line}`)
      .join("\n")}`,
    "Fix the cause rather than the symptom. One `edit_file` call per change, in the file the" +
      " problem names, and nothing else. Then `submit_answer`."
  );
  return sections.join("\n\n");
}

/**
 * The scenario list, before and after the streamer's feedback, marked so the model can see
 * exactly what the change is meant to touch.
 *
 * Matched by text: an untouched sentence is one whose exact string is in both lists. That is
 * enough — an *edited* sentence reads as a removal plus an addition, which is the honest shape
 * of "this sentence no longer says what it said". The unchanged sentences are the regression
 * fence: they are what the revised bundle must keep doing.
 */
function renderScenarioDiff(previous: Scenario[], amended: Scenario[]): string {
  const before = new Set(previous.map((s) => s.text));
  const after = new Set(amended.map((s) => s.text));

  const lines = amended.map((s) =>
    before.has(s.text) ? `- ${s.text}` : `- ${s.text}  ← NEW`
  );
  for (const s of previous) {
    if (!after.has(s.text)) lines.push(`- ${s.text}  ← REMOVED`);
  }

  return `
## What it must do now

The sentences the streamer had approved, updated by the change they just asked for. Everything
not marked is unchanged and **must keep working exactly as it does** — this is a targeted edit,
not a rebuild.

${lines.join("\n")}
`.trim();
}

/**
 * The user turn for **step 13** — the first round of a revision.
 *
 * A revision is not a repair (the bundle is not broken) and not a fresh generation (almost all
 * of it is right and the streamer is looking at it). So it starts from the current files, shows
 * the streamer's words verbatim and the scenario diff, and its one load-bearing instruction is
 * *leave everything else alone*. Rounds after this one, if validation or a test fails, are
 * ordinary `buildRepairPrompt` repairs.
 *
 * Same system prompt as every other call here, so the derived-contract prefix is shared.
 */
export function buildRevisePrompt(
  description: string,
  feedback: string,
  previousScenarios: Scenario[],
  amendedScenarios: Scenario[],
  files: GoofBundleFiles,
  tests: string
): string {
  const sections = [
    `This goof is already running on a stream. The streamer wants one change.\n\n` +
      `It was originally described as:\n\n"${description.trim()}"`,
    `The change they asked for, in their words:\n\n"${feedback.trim()}"`,
    renderScenarioDiff(previousScenarios, amendedScenarios),
    renderOutwardRule(amendedScenarios),
  ];
  if (tests.trim().length > 0) sections.push(renderFixedTests(tests));
  sections.push(
    `## The bundle as it runs now\n\n${renderBundle(withoutTests(files))}`,
    "Change only what the request needs. The streamer is looking at the current overlay and" +
      " control panel; a layout, a wording, a colour or a control they did not ask about must" +
      " not move. Fix the cause, not the symptom. Answer with the complete bundle again — every" +
      " file, including the ones you did not touch."
  );
  return sections.join("\n\n");
}

/**
 * The user turn for **step 13** — the first round of a revision, in its **v2 shape**.
 *
 * Same content as {@link buildRevisePrompt} — the same feedback, the same scenario diff, the
 * same running bundle, the same fixed tests — with the round's *interior* changed. The model
 * edits a working copy with `edit_file` and answers `{caveats}`; it does not re-emit five
 * files.
 *
 * **Why a revision needed this as much as a repair did, and more.** The closing line of
 * `buildRevisePrompt` read *"Answer with the complete bundle again — every file, including the
 * ones you did not touch."* That is the instruction STATUS.md names as the cause of the
 * 2026-09-28 racing-animation bug, and it was still sitting on the step-13 prompt: a
 * revision is the one call a streamer watches happen, against an overlay and a control panel
 * they are looking at *right then*, and the prompt told the model to rewrite the whole thing.
 * Rounds 2+ of a revision have been `edit_file`-shaped since `1c10eb4`; round 1 — the one
 * that carries the streamer's actual request — was not.
 *
 * The three differences from the v1 shape, each doing work:
 *
 * 1. **The answer instruction is at the top**, before the detail. A revision's user turn is
 *    the widest one there is: the whole running bundle plus the diff plus the tests.
 * 2. **It says the files are already there.** The harness holds a working copy seeded from
 *    the running version; a model told to "submit the complete bundle" against a bundle it
 *    has not been given will ask for it.
 * 3. **The closing instruction is a reversal.** Not "leave everything else alone" as a *hope*
 *    attached to an instruction to rewrite everything — a working copy has no path from one
 *    file to another.
 */
export function buildEditRevisePrompt(
  description: string,
  feedback: string,
  previousScenarios: Scenario[],
  amendedScenarios: Scenario[],
  files: GoofBundleFiles,
  tests = ""
): string {
  const sections = [
    `This goof is already running on a stream. The streamer wants one change.\n\n` +
      `It was originally described as:\n\n"${description.trim()}"`,
    `The change they asked for, in their words:\n\n"${feedback.trim()}"`,
    "**The files are already here, and they are right except for what the request is about.**" +
      " Change them with `edit_file` — one call per change, giving the exact text as it is" +
      " now — and when you are done call `submit_answer` with the `caveats` field and nothing" +
      " else. The files you leave behind *are* the answer; there is nowhere to send them.",
    "**Change only what the request needs.** A layout, a wording, a colour or a control the" +
      " change did not ask about must come out of this round byte-for-byte identical. You are" +
      " not rebuilding the goof, you are changing one thing about the one they are watching.",
    // The reason is different from a repair's even though the rule is the same: on a
    // revision the tests were *just rewritten* by `reviseTests`, which is the whole point of
    // step 13. The round still may not touch them — a different call owns that file, and a
    // round that edits the assertions it is being held to is grading its own work.
    "`logic.test.ts` is not editable and cannot be made so. The acceptance tests for this" +
      " change were just rewritten by their own call, and a test is not fixed by rewriting" +
      " it — change the code the change is about.",
    renderScenarioDiff(previousScenarios, amendedScenarios),
    renderOutwardRule(amendedScenarios),
  ];
  if (tests.trim().length > 0) sections.push(renderFixedTests(tests));
  sections.push(
    `## The bundle as it runs now\n\n${renderBundle(withoutTests(files))}`,
    "Change only what the request needs, in the file or files it is about, and nothing else." +
      " One `edit_file` call per change. Then `submit_answer`."
  );
  return sections.join("\n\n");
}

/**
 * The user turn for the tests call of a **revision**.
 *
 * The acceptance criteria genuinely change here — that is the whole point of the feedback — so
 * this call rewrites `logic.test.ts`, unlike a repair round which may never touch it. But the
 * cases for sentences the streamer did *not* change are approved behaviour, and a revision must
 * not silently drop them: the previous file is shown as the strong anchor, and the instruction
 * is to carry those cases through behaviourally intact and write or change only what the diff
 * marks.
 */
export function buildReviseTestsPrompt(
  description: string,
  previousScenarios: Scenario[],
  amendedScenarios: Scenario[],
  previousTests: string,
  platforms: readonly PlatformId[] = []
): string {
  return `
Rewrite \`${BUNDLE_TEST}\` for this goof after a change the streamer asked for. The
implementation will be edited to match your file, exactly as it was the first time.

"${description.trim()}"

${renderScenarioDiff(previousScenarios, amendedScenarios)}

## The tests as they stand

This is the file the running goof passes today. The cases for sentences that did **not** change
are approved behaviour — keep each of them, asserting the same thing it asserts now (you may
rename nothing). Write a new case, or change an existing one, only where the diff above marks a
change.

\`\`\`ts
// ${BUNDLE_TEST}
${previousTests.trim()}
\`\`\`

## One case per sentence

Every sentence in the updated list above must have a case named with it **exactly**, character
for character — the same rule as the first time. Extra cases after them are welcome.

## What a case may do

Unchanged from the first time: drive the goof from outside (\`press\`, \`say\`, \`advance\`),
assert what the platform observed (\`state()\`, \`spoken()\`, \`pool()\`, \`controls()\`,
\`logs()\`), pin every draw with \`test.random\`, never assert something fires on its own after
a delay.
${
  platforms.includes("twitch")
    ? "\nThis goof targets Twitch, so the handle also has `test.setViewers(n)`, " +
      "`test.raid({ from, viewers })`, `test.follow()`, `test.sub()`, `test.resub()`, " +
      "`test.gift()`, `test.cheer({ bits })`, `test.streamOnline()`, `test.streamOffline()` — " +
      "each async and settling like `say()`. Drive a viewer-count crossing with `setViewers`.\n"
    : ""
}

${renderWatchableGuidance(true)}

Keep the \`test.beat(...)\` and \`demonstrates\` markers the previous file already has, and add
them to any case you write or change. If the previous file opens with an edge case rather than a
headline take, moving the headline first is welcome — but rename nothing and change no assertion
in a case whose sentence did not change.
`.trim();
}

/**
 * The user turn for the changelog call — a cheap model writing what a streamer on an older
 * version needs to know before they move to this one.
 *
 * Not a diff and not the model's summary of the code: it is written from the scenario change
 * and the streamer's own feedback, in the same stream terms the scenarios are in. One to three
 * short lines. Runs on the cheap draft model with thinking off — it is a rephrasing task, not a
 * reasoning one.
 */
export function buildChangelogPrompt(
  previousScenarios: Scenario[],
  amendedScenarios: Scenario[],
  feedback: string,
  caveats: string[] = []
): string {
  return `
A streamer changed one of their goofs. Write the changelog for the new version: what someone
still on the old version would notice if they updated.

The change they asked for:

"${feedback.trim()}"

${renderScenarioDiff(previousScenarios, amendedScenarios)}

${renderChangelogCaveats(caveats)}
## The changelog

One to three short lines, each a plain sentence a streamer would say — what the goof does
differently now, on screen or on the panel. No version numbers, no file names, no "the code
now…". If the change is small, one line is right.
`.trim();
}

/**
 * What the build admitted it could not fully do, folded into the one call that ever writes a
 * user-facing sentence about this version.
 *
 * Without this, the scenario diff above is read as ground truth — "the sentence now says X, so
 * X is what happened" — because this call never sees the code and has no other way to know
 * otherwise. A build can validate, pass every test, and still not be X; that gap is real and
 * this is the one place left to say so instead of a changelog quietly restating the request as
 * an accomplished fact.
 */
function renderChangelogCaveats(caveats: string[]): string {
  if (caveats.length === 0) return "";
  return `
## Where it fell short

The build could not fully do everything the change above asked for. Write the changelog around
what is true, not around the request — if a line above would overclaim given what follows,
say what actually changed instead, or say both: what changed and what still does not work the
way they asked.

${caveats.map((line) => `- ${line}`).join("\n")}
`;
}
