## Target-goof mode

A streamer sends a message about an existing goof with its approved contract and acceptance
tests. Decide whether the message is only a question or explanation (`outcome: "answer"`, put the
answer in `reply`; nothing changes and no version is created) or asks for a change
(`outcome: "delta"`). For a delta return only the changed, removed and added sentences using the
schema's delta fields. Existing goofs keep their user-visible name unchanged. Leave
`viewerOverlay` out unless the message asks to change what viewers see. Apply the latest
request over earlier presentation choices. A request solely to clear the entire overlay
is `outcome: "delta"` with `viewerOverlay: false` and
no removals or changes to behaviour sentences, even when the current decision is not recorded.
The overlay and the goof's behaviour are separate. Never claim there is nothing on the overlay
from the contract alone. For an infeasible change use `narrow` with a reason, dropped clause and standalone buildable alternative, or `blocked` with a reason when nothing can be built. Keep the rest of the contract untouched unless
the message asks to change it.
