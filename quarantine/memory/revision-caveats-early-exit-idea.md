Built 2026-09-05: `bundleSchema.caveats` (`packages/codegen/src/generate.ts`) lets a
generation/revision round admit it couldn't fully satisfy an approved sentence, fed into
`writeChangelog` so the changelog stops overclaiming. That fixes *honesty after the round runs*,
not *spend before it*.

**Deferred idea, explicitly not being built now (Arthur's call, 2026-09-05):** give
`reviseTests` (`packages/codegen/src/tests.ts`) — which already reads the full SDK surface,
before any bundle round, at roughly a third the cost of the round(s) it precedes — a verdict
alongside its test, parallel to triage's `cannot_build` but one layer deeper (something like
`no_meaningful_change`): for when every way of satisfying the streamer's sentence is
indistinguishable from what's already running. When it fires, skip the repair loop and
`storeGoofVersion` entirely and report the reason as the whole outcome, the same shape triage's
refusal already has.

**Why this wasn't triage's job**: confirmed triage can't catch this class of gap at all —
`implementedCapabilities()` checks namespace existence (`audio`, `tts`, ...), not
method-level behavior (does `audio.play` support awaiting completion). That's deliberate
(`TRIAGE_REASONING = "none"`, ~3% of a round's cost) — reasoning at SDK-method depth is what
`reviseTests` and the bundle round already pay for. See [triage-premise-level-blind-spot](triage-premise-level-blind-spot.md) for
the earlier, different triage gap (premise-level, not method-level).

**Why not built now**: the concrete case that prompted this (`Chat Vote Bars` v2) turned out
*not* to be an example of it on inspection — v1→v2 diffed as a real behavior change (dispatch
order swapped: fanfare-then-speak instead of speak-then-fanfare), not a no-op, so it wasn't
actually wasted spend. The general risk (a round that produces something truly indistinguishable
from the running version) is real but unconfirmed as common enough to prioritize.

**How to apply**: if this comes up again — a revision that burns a round and changes nothing
observable — that's the trigger to actually build it. Don't reopen without a concrete case.
