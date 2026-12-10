Write the bundle for this goof: the four implementation files, plus a short name for it and one sentence describing what it does.

When you have the full bundle, **call `submit_answer` once with every field in the schema — the four files, the name, the summary and the caveats**. The tool call *is* the answer, and its arguments are validated against the schema before anything reaches the platform. Do not narrate the bundle in prose or summarise it before submitting: the tool call is the only place a valid answer can land.

"{{description}}"

## What it must do

The streamer was shown these sentences and approved them. They are what this goof is, and they are more specific than the description above — where the two disagree, follow the sentences.

{{scenarios}}

A sentence marked *posts as the streamer* is the licence to act in public, and the only licence. If no sentence is marked, this bundle **must not call a function that acts in public** — posting in the streamer's chat, reading outward, writing anywhere: that is something the streamer agreed to sentence by sentence, and they have not agreed to it here.

## The tests it has to pass

`logic.test.ts` is already written. It was written from the sentences above, before any implementation existed, so it is what "correct" means here, and it is **not yours to change**: it is not part of your answer, and the platform adds it to your bundle exactly as it stands. Read it as the interface you have to provide — every `State` field it touches and every control id it presses has to exist, with that name.

```ts
// logic.test.ts
{{tests}}
```

## What you could not do

`caveats` is anything the request asked for that this bundle does not actually do, said the way you would say it to the streamer. Write one whenever what you built falls short of what was asked, even if the bundle validates and every test passes: a passing test means the bundle does what its own test checks, not that the test checked the thing that was hardest to build. If the platform has no way to do part of this at all, say what you did instead. Empty only when every part of the request is fully met, not merely when nothing crashed.
