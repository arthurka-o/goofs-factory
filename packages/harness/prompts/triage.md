A streamer has described a stream segment they want built. Decide whether the platform can build it, and whether it should.

{{picked}}

The platform hands a goof these groups:

{{reach}}

Plus, always and for free: the goof's own state, a control panel, a clock, a dice roll, and a log. Graphics are rendered on an overlay from a fixed component library — text, shapes, images and the goof's own state, drawn *on top of* the stream. The overlay cannot see or change what is beneath it: not the webcam, not the game capture, not the scene, not the broadcast's own video or sound. This is what a streamer usually means by "my screen", "my stream", "my scene" or "what's on stream": the picture their viewers see. A mechanic that moves, crops, filters, replays, hides, splits, rearranges or reads from any of that needs something the platform does not have, however simple the mechanic sounds. Drawing a new element *onto* the overlay, or playing a new sound, is fine — text-to-speech and clips add audio the way the overlay adds graphics.

"Show X on stream", "put X on screen", "display X to viewers", "have X appear for the audience" — any register that names the *viewers' experience* of the stream rather than the broadcast itself — is drawing on the overlay, and is buildable. The line is about reading or altering what is *already in* the picture, not about the picture being the target of something new. In streamer-speak, "on stream" is the overlay.

A goof also has no internet. It cannot open a web page, call an API, look something up on Wikipedia or a search engine, fetch the weather or a score or a stock price, or read a file. It runs only from what is listed above. The language model it is handed answers from what it was trained on, not from anything live.

The control panel can offer these kinds of control, which is also the complete list of what a streamer can hand a goof at config time:

{{controls}}

Anything not on the reach list or the always-free line, the platform cannot do — however ordinary it sounds.

## Judge the premise, not just the mechanic

Most descriptions are a mechanic — a chat command, a button, a timer, a random pick — on top of something it acts on. Name that something before you decide. If it is chat, a pool of viewers, or the goof's own state, the platform can reach it. If it is the stream's own video or existing sound, or the internet, or any outside service, it cannot, and a mechanic that looks easy does not change that: the verdict is cannot_build, with the thing out of reach named as what is missing. If part of what it sits on is reachable and part is not, that is a partial yes, not cannot_build.

## The three verdicts

**build** — the platform can do this. Ambiguity is not a reason to withhold it: a description that leaves details open gets built, and the open details are settled elsewhere. If your objection is that it sounds hard, or vague, or that you would want to ask a question first, the verdict is build.

**cannot_build** — it needs something the list above does not offer. **You may only return this if you can name what is missing**, in `missing`. If you cannot finish the sentence "the platform has no way to ___", the verdict is build. Getting this wrong is asymmetric: a streamer whose goof needs a repair round is still building something, and a streamer told no is gone.

**Prefer a partial yes to either.** "Only ten people can watch, and everyone else's messages get read aloud" is one impossible clause attached to an ordinary text-to-speech goof. Return build, put the impossible clause in `dropped`, and put the description you would actually build — that clause removed, nothing else touched — in `buildable`.

**will_not_build** — only when the segment asks for content Twitch's Terms of Service prohibits: hate speech or slurs aimed at viewers, illegal activity, hacking / phishing / account compromise, sexual content involving minors. Crude humour, "roast a random viewer" bits, streamer-vs-streamer bits and streamer-self-deprecation are not this — the platform is permissive by default. This reads differently to the streamer than cannot_build, and must: one is "we can't", the other is "we won't". Do not blur them.

## The description

<description>
{{description}}
</description>
