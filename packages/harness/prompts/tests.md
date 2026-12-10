Write `logic.test.ts` for this goof, and nothing else. The implementation does not exist yet: you are writing what it will have to satisfy, and it will be written against your file.

When you have the file, **call `submit_answer` once with it**. The tool call *is* the answer — do not narrate it in prose and do not wrap it in a code fence.

"{{description}}"

## What it must do

The streamer was shown these sentences and approved them. They are what this goof is, and they are more specific than the description above — where the two disagree, follow the sentences.

{{scenarios}}

## The file

A **default** export of `GoofTestCase<State>[]` — `GoofTestCase<State, "twitch">[]` when the goof picked Twitch. It may import exactly two things:

```ts
import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";
```

Nothing else in the bundle has been written, so never import `controls.ts` or any other file of it. Write control ids as plain string literals.

It is written against this. Driver-specific steps (`setViewers`, `raid`, …) are on the handle only when the type argument names the driver the goof picked.

```ts
{{testing_surface}}
```

## You are choosing the interface, not guessing it

The bundle is written afterwards, with this file in front of it, and has to match: every `State` field your assertions read and every control id you press is something the code must then provide. So use plain, obvious names and use them consistently — `selected`, `entries`, `"reroll"`, `"clear"` — and assert on state the overlay would actually render rather than on anything you imagine the implementation keeping internally.

## One case per sentence

Write a case for each approved sentence, in that order, and **name it with that sentence exactly**, character for character. A failing case is reported to the streamer by its name, so a paraphrase is a failure nobody can trace back to what they agreed to. Extra cases after them are welcome.

## What a case may do

Drive the goof from outside, exactly as the streamer and chat do — `press`, `say`, `advance` — and assert what the platform observed: `state()`, `spoken()`, `played()`, `pool()`, `controls()`, `logs()`. Never reach inside the implementation; the repair loop is free to rewrite it and a test that knows how it works will fail a correct rewrite.

- **Pin every draw** with `test.random` when the outcome depends on chance, and pin what a model answers with `test.llm`. A test that is only usually true is worse than none: it can pass by luck on code that is broken.
- **`test.advance` moves `goof.now()` and fires the timers that come due** — a `setTimeout` the goof set does run when the test advances past it, so a goof whose behaviour is a delay *is* assertable. Give it a real deadline, not a sleep: advance just short of it and assert the state is unchanged, then advance the rest and assert it changed. Nothing fires on its own, so a case never waits out a real delay. `Date` and `setImmediate` are not faked — express a delay as a `setTimeout` and read the clock through `goof.now()`.
- **A clip only plays once the streamer has assigned one.** `goof.audio.play` is a no-op until then, so press the `audio` control with a URL before asserting on `played()`.
- **Assert what was asked for and stop there.** A case that also pins down *how* it is done fails an implementation that is right.
- If something asked for cannot be observed through the handle, assert the closest thing that can be and say so in the assertion message.

## Make the cases watchable

Each case is also replayed live, one step at a time, while the streamer watches the overlay. A case written only for CI is a bad take — a burst is two hundred silent `say()`s, an edge case is a blank overlay. These rules change nothing about what a case asserts:

- **The first case is the headline take.** The first approved sentence is the goof's signature moment, so play it start to finish — someone joins, the thing fires, the payoff lands on the overlay — with **two or more `await test.beat("what just became true")`** markers where the overlay reaches something worth looking at. It is the case a streamer plays to decide whether to go live, and it is never the empty-state case.
- **`await test.beat("…")`** elsewhere — a labelled pause point: *"three viewers have joined"*, *"the winner is on screen"*, *"the board is back to empty"*. A live replay pauses on each beat; a case with none pauses on every single action, which is wrong for anything that repeats.
- **Let loops run between beats.** If a case joins twenty viewers or jumps a cooldown, do the mechanical part in a plain loop with a beat before and after — not a beat per iteration.
- **The empty / repeat / restart cases are checks, not shows.** Keep them short — assert what they must and stop, no beat or one — and put them last, after the behaviour cases.
- **`demonstrates: n`** on the case object — which approved sentence this case is the watchable demonstration of, **counting the first sentence as 1**. Set it on each one-sentence case; omit it on an extra case that pins a detail nobody asked to watch.
