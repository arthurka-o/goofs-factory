The bundle you wrote for this goof does not pass, and the streamer is waiting on it.

"{{description}}"

## What it must do

{{scenarios}}

A sentence marked *posts as the streamer* is the licence to act in public, and the only licence. If no sentence is marked, this bundle must not call a function that acts in public — posting in the streamer's chat, reading outward, writing anywhere.

## Problems

{{problems}}

## The bundle as it stands

The files are already here, and they are right except for what the problems name. Change them with the tools; the files you leave behind are the answer.

{{files}}

## The tests it has to pass

`logic.test.ts` is not editable and cannot be made so. It was fixed before this round, and a failing test is not fixed by rewriting it — fix the code the test is complaining about.

```ts
// logic.test.ts
{{tests}}
```

## What to do

Fix the cause, not the symptom: most real failures are a disagreement *between* two files, so the fix for a problem in one of them may belong in the file that caused it. **Change only what the problems are about** — a file that is not named in a problem, and is not part of the fix, must come out of this round byte-for-byte identical. You are not rewriting the bundle, you are repairing it. Run the checks when you think you are done.
