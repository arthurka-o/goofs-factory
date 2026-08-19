How a goof is written well, as opposed to merely correctly.

Its first audience is whoever writes a bundle by hand today. Its second is the **codegen prompt**
([Implementation Plan](Implementation%20Plan.md), M6), which needs the SDK's type surface, the
overlay component signatures, a worked example — and this: the judgement that separates a goof
that typechecks from one a streamer can actually use. That half cannot be recovered from the
types, and every rule below was learned by getting it wrong first.

Read [Architecture](Architecture.md) for the ownership boundary and [Implementation
Plan](Implementation%20Plan.md) for the contract. This is downstream of both: it assumes the
contract and talks about how to use it.

## The bundle

Five files, four required. `state.ts` exports `initialState` and the `State` type,
`controls.ts` exports `controls` (the initial declaration, stored on the version so the panel
can render before the goof ever starts), `capabilities.ts` exports `capabilities`, `logic.ts`
default-exports `start(goof)`. `view.tsx` is optional — a goof with no overlay presence is
legitimate — and default-exports a component taking `{ state, controls }`.

`start()` receives one context object and may return a cleanup function. It is called once per
*instance*, and one compiled definition serves many instances, so a bundle must hold no module
state: everything a goof knows lives in `state` or in control values.

## Controls

### The declaration is the panel

`goof.controls.declare(list)` is a publish, not a registration. Call it at startup and again
whenever anything it shows has changed — the panel renders the current declaration and nothing
else. Bingo's marks are not a separate channel; they are `state: "marked"` on the grid's cells,
which means the board is only correct because it is re-declared on every press.

The corollary is easy to miss and produces a goof that looks broken: **anything the panel shows
must be pushed by a re-declaration.** A control handler that changes state but forgets to
re-declare leaves the panel showing the old world, and the streamer sees a dead button.

### Prefer one bulk control to many small ones

Bingo's first square editor was a 25-option `select` naming a square plus a `text` field to
rename it. It typechecked, it worked, and it was unusable: editing a board is a bulk operation,
and the design forced one round trip per square through a dropdown.

The replacement is a multiline `text` control holding the whole board, one square per line. Ask
what unit the streamer actually thinks in — a board, a cast, a rule set — and make the control
that shape, even when the state underneath is a collection of items.

### `group` is how a control says "I operate this goof"

The panel places controls by kind: actions and grids on the desk, valued controls in the rail as
config. That is right for a voice binding and wrong for a text field that rewrites the board, and
a kind cannot tell those apart. A control carrying `group` renders on the desk in a titled block
instead. Use it for anything the streamer touches *while running the goof*; leave it off for
things set once.

### Valued controls are the config mechanism

`button` and grid presses are transient. Every other kind carries a value that persists on the
instance and is restored on the next start, so "which voice", "board size" and "viewer cap" need
no separate mechanism — `goof.controls.value(id)` reads the current one at startup.

Persistence is the point, and it is also why removing a control is not free: its value outlives
it until the instance repins to a version that no longer declares it.

### `controls.set` when a control edits something you also change

A control that *edits* state the goof changes by other means cannot stay in sync on its own.
Bingo's board is a textarea, and it is also shuffled, resized and cleared — without writing the
text back, the field goes on showing what was last typed while the board says something else.

`goof.controls.set(id, value)` is that write-back. It persists exactly like a press and
deliberately does **not** invoke the control's handler, because a handler that normalizes its own
control is the ordinary case rather than an exotic one — bingo's textarea handler pads or
truncates to the board's size and writes the result back — and dispatching would recurse forever.

### Normalize input, then write back what you stored

Never trust the shape of a value. Bingo's textarea handler pads or truncates to exactly the
board's square count, so the board and the size control can never disagree, and then `set`s the
normalized text so the field shows what was actually stored rather than what was typed.

### Control families arrive by prefix

A grid press dispatches `"<gridId>:<cellId>"` — an id matching no declared descriptor, which is
deliberate. Take delivery with `onPrefix("board:", …)`. The same shape is how any generated
family works: `piece:e4`, `persona:3`.

## State

Opaque to the platform, shallow-merged at the top level. A published array **replaces** the
array — there is no index-merge, and relying on one is the specific bug bingo exists to catch.

State is durable across overlay reloads and runtime restarts, so `start()` runs against
rehydrated state, not against `initialState`. Anything that shouldn't survive a restart is the
goof's to normalize in `start()`.

**Indices are positions, not identities.** Bingo's marks are indices into `cells`, so renaming a
square keeps its marks — the square stayed put — while resizing the board clears them, because at
a different width index 7 is a different square. Whenever state cross-references itself by
position, decide explicitly which operations preserve those references and which invalidate them.

## The platform owes memory, not content

A goof should not ship the streamer's material. Bingo's board starts empty: twenty-five stock
squares were us writing their board for them, and on a bingo board the squares are the entire
joke. What the platform owes is that whatever they write survives — a reload, a restart, and the
gap between two streams.

This cuts against a model's instinct to be helpful by pre-filling. Ship structure (a 5×5 board, a
cast of three roles, a rule slot) and leave the words to the streamer. Content defaults are right
only where they are *mechanically* required, and even then prefer an empty value the streamer
can obviously fill over plausible filler they have to notice and delete.

Blank is a legitimate value, not an error. Bingo keeps empty lines as written, because a
half-filled board is the normal state of one being filled in live, and silently dropping blanks
would renumber every square below the gap while the streamer was still typing.

## The streamer is in the loop on purpose

From the [Goof Catalog](Goof%20Catalog.md): a lot of what makes these goofs funny is hand-driven.
The streamer picks the funniest suggestion, marks their own squares, overrules the model. That is
not missing automation — "funniest" is the judgement a model is worst at and a human makes
instantly.

So a goof's controls should let the streamer drive by default and offer automation as an option,
not the reverse. When in doubt, add the manual control.

## Capabilities

Declare exactly what the bundle reaches for: `chat`, `pool`, `tts`, `llm`. `state`, `controls`
and `log` are universal and not declarable. An empty array is a meaningful declaration — it says
this goof touches nothing external — and reaching for something undeclared warns once per
instance without withholding anything.

## Chat, speech and platforms

- **Chat is filtered by the platform** on ingestion, for every goof that reads it. Do not filter
  chat in a goof; the platform's policy is the one that cannot be forgotten.
- **`msg.source` says which connection delivered a message**, as an opaque `id` plus a display
  `label`. Group by the id, render the label, and never compare the id to a literal —
  `msg.source.id === "twitch"` is unswappable and silently does nothing on any other platform. A
  versus goof is "whichever sources are connected, in competition".
- **Audio is the platform's.** `goof.tts.speak(text, { as, voice })` names a *speaker* and a
  *voice alias* — a role the streamer binds to a concrete voice. Never a vendor's voice id, never
  an audio URL, never a `speaking` flag in state.

## The view

Default-export a component taking `{ state, controls }`. Compose
`@goofs/overlay-primitives`: `Stage`, `Anchor`, `Stack`, `Panel` for layout; `Avatar`,
`SpeakingAvatar`, `NameTag`, `Subtitle`, `Callout`, `Board`, `Cell`, `StatBar`, `Veil` for
content. Reference tokens; never write a raw pixel value, hex color or `@keyframes`, so a
streamer's theme restyles every goof they own without a bundle being regenerated.

The view is a *view*: it renders state and never owns it, never calls the network, never reaches
for `document` or `window`, and never uses `dangerouslySetInnerHTML`. Chat text is
attacker-controlled by nature, and React's escaping is what makes rendering it safe.

## Anti-patterns, each learned the hard way

| Don't | Because |
|---|---|
| Change state without re-declaring the controls that show it | The panel keeps rendering the old world and the control looks dead |
| Pre-fill the streamer's content with plausible filler | The content *is* the goof; ship structure, not words |
| One control per item when the streamer edits in bulk | A 25-option picker to rename squares is technically fine and miserable to use |
| Mark a valued control as config when it operates the goof | It lands in the rail, a tab away from what it edits — declare a `group` |
| Assume a control value is well-formed | Normalize to what the state actually needs, then `set` the normalized value back |
| Treat positional references as stable across a reshape | Marks are indices; resizing moves what index 7 means |
| Hold anything in module scope | One compiled definition serves many instances; module state leaks between streamers |
| Branch on which chat provider is bound | It is unswappable and breaks on the next platform |
| Filter chat, touch audio URLs, or name a vendor's voice | All three are the platform's, and doing them in a goof is how they get forgotten |

## Worked examples

`goofs/spotlight` — chat, viewer pool, TTS, flat scalar state, one avatar.
`goofs/bingo` — collection state, a grid control plus a bulk text editor, a grouped editing
surface, and no capabilities at all.

They are deliberately different on every axis a goof can differ on, which is what makes them a
contract test rather than two examples of the same thing. Between them they exercise nearly
every rule above; when adding a rule here, prefer making one of them demonstrate it.
