# Cleanup plan

Executed. The code is the record; what is left here are the decisions the code cannot say.

## What this is

The repo grew eight words for what a goof can reach. Four of them describe the same thing twice,
and the code that keeps the copies in agreement is where the bugs live. This plan deletes the
copies, deletes the checks that existed only to compare them, and renames what is left into words
that say what they mean.

Two things it does not do. No sandboxing — that is a separate project. No OBS integration — this
lands first, and OBS lands on top of it.

## What goes away

- `capabilities.ts` from every generated bundle, and the list of permission names in the prompt
- the hand-written capability list in the SDK: the union, the three arrays, the four reserved names
- the harness check on that file, and the runtime warning when a goof used something undeclared
- the table of dotted function names and `kind` tags, and the tree builder that walked it
- the `as TwitchContext` cast
- the hardcoded picker list, and the `["twitch"]` fallback in three places
- the `kind` and `spec` columns, which nothing reads
- the library card's "what this goof touches" chips
- the second copy of the Twitch scopes, of the environment table, of the audio-directory rule and of
  the contract-package list; the second and third copies of the vendor and provider names; four
  inline enums in the database schema; and the inverse mime map

## What stays

- the type each group exposes — that is now the only list of functions a goof can call
- each driver, writing its own object, typed against that type
- the prompt
- the typecheck of the model's code, the tests it writes, and the repair loop
- the rule that a goof must not post in the streamer's chat without an approved sentence — now
  computed from the code instead of read off a declaration
- the spend limit and the usage record
- the startup guards on our own configuration

## The batches, as executed

Verify after every batch:

```
pnpm -w typecheck && pnpm -w lint && pnpm -w test
```

In this sandbox pnpm cannot run. Per package: `node --import tsx --test test/*.test.ts`, and the
web package needs `--conditions=react-server`.

### B0 — fix the measuring script

No repo change. The script that measures prompt bytes names slots that later batches rename. Edit
it in the same commit as the rename, or the before/after diff lies.

### B1 — `PlatformId` becomes `PickedId`, and the arities come from the registry

Type-only. Nothing else compiles until this lands. The harness stops hardcoding `"twitch"` three
times and enumerates every subset of the picked set instead.

Prompt: -22 bytes with no pick, -30 with Twitch, -8 in the testing surface.

### B2 — each driver writes its own typed object

The table and the tree builder go. `dispatch.ts` is deleted. The cast goes. A driver returns an
object annotated with the group's type, so the compiler checks that it provides exactly what the
type promises.

Prompt: **0 bytes. The surface must be byte-identical before and after.** That is this batch's
acceptance test.

### B3 — the harness computes "acts in public" from the code

The big one. The harness already builds a TypeScript program to typecheck a bundle; it now also
asks that program whether the bundle calls a function that acts in public. `capabilities.ts` and
everything that reads it go, and the bundle goes from five files to four.

Prompt: the surface loses 1,539 bytes. Net per prompt: +2 with no pick, -22 with Twitch.

One commit, because the typecheck fails between deleting the file and fixing its readers.

Product change: the library card loses its chips.

### B4 — `platforms` becomes `picked`, and the definition row's shape

The picker stops being a hardcoded list. The `kind` and `spec` columns go. The database migration
is regenerated from scratch rather than hand-edited.

Prompt: -2 bytes per prompt template.

One commit, because every runtime and web test builds its database by migrating from the folder, so
a schema change without a regenerated migration breaks all of them at once.

### B5 — `dispatchControl` becomes `routeControl`

59 occurrences across 18 files. Zero behaviour change, zero prompt bytes. Its own batch, so a rename
can never be mixed into a behaviour change.

### B6 — the remaining duplicates

Scopes, the environment table, the audio-directory rule, the contract-package list, the vendor and
provider names, the four inline enums, the mime map. Each is the deletion of a second copy.

## Decisions, as answered

| | decision |
|---|---|
| Which Twitch functions act in public | none — no Twitch function posts, reads outward or writes |
| Where `chat.send`'s public fact lives | a plain constant in the harness, not a registry entry |
| What the prompt lists instead of permissions | one line per group a goof can reach |
| The field's name | `publicActing` |
| The `kind` column | deleted |
| The `spec` column | deleted — it has no reader anywhere |
| The library card's chips | deleted |
| `SDK_VERSION` | 7 becomes 8, which rebuilds every cached compile |
| `registerIntegrations` | becomes `registerDrivers` |
| `dispatchControl` | becomes `routeControl`, in its own batch |
| Where `PickedId` lives | stays in `twitch.ts`; move it the day a second driver exists |
| The driver's dependency | a required factory, not an optional source |
| The `picked` slot's empty sentence | reworded during execution — see below |
| Whether `picked` may be empty | yes at the harness; the runtime keeps its fallback |
| The environment table's home | a new `@goofs/config` package |
| `ttsAudioDir` | a sibling `paths.ts` in platform-primitives, importing only `node:path` and `node:url` |
| The mime map | state once that a stored `.wav` is served as `audio/wav` |
| The LLM vendor names | delete the union, keep the lookup chain |
| The creation screen's list | static website content — names, icons, which are included and which are addable |
| The creation screen's heading | "Available integrations" |
| The site's list type | the union is `Reachable`; the file and constant keep the consumer's word |
| The metered-usage record | moves to `@goofs/types`, so the database stops pointing up at the runtime |

## Where the execution changed the plan

Three decisions were taken while the work was landing, and each is a fact the code now carries:

- **The `picked` slot's empty sentence changed.** It was to stay byte-identical, and for a while
  it did — but it said "streaming platform", the word this cleanup retired, and it enumerated the
  neutral core as "chat, its own state, controls, voice, and the language model" while the reach
  slot beside it listed audio, chat, llm, pool and tts. Two lists of the same thing, disagreeing,
  inside one prompt. It now says the reach list carries the answer:
  "This goof picked no driver: everything it can reach is in the neutral core."
- **The gate prompts gained the clock and the dice.** The reach list leaves the state, the
  controls, the clock, the dice and the log out, because the prompt describes them in prose. The
  generation prompt did; the gate prompts did not, so a request for a countdown reached a gate
  that had been told it was out of reach. The always-free line in the three gate prompts now
  names all five.
- **The database stopped depending on the runtime primitives.** The usage column's type is the
  metered-usage record, which lived in `@goofs/platform-primitives` — and that package depends on
  Twitch, which depends on the database. The record moved to `@goofs/types`, which both already
  depend on, and the edge is gone.

## Follow-ons, not in this plan

- **Icons for the integrations.** There is no static icon set. The icon machinery that exists
  composes a mark per *goof* from a glyph stock with the model choosing the glyphs. The creation
  screen's list carries a hand-drawn mark per entry for now; a shared set is new work.
- **Sandboxing.** The fifteen lint rules stay until it lands.
- **The OBS integration.** `docs/OBS Integration.md` describes it against the architecture that
  exists now. OBS is the first second driver, and it is what proves the driver's shape is right.

## Where the detail lives

The change set the execution worked from — every file, line number, verification command and the
eighteen decisions with their evidence — is in the repo's scratch at `.fleet/cleanup/`, with the
raw worker reports beside it. The scratch is not tracked; the code is the record.
