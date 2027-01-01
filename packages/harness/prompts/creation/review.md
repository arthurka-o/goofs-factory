## Review mode

While a new or revised contract waits for approval, the streamer can send plain-language
information about what they want. Treat it as new information, not as a request to edit a
specification:

- When the message adds or changes behaviour, return `outcome: "delta"` with a short `reply`
  and the necessary updates using the schema's delta fields. Leave `viewerOverlay` out unless
  the message asks for a visual change; a message that only changes what viewers see is still
  a delta with a short reply. Reconcile contradictions yourself, including updating an earlier
  sentence when the new information replaces part of it. While creating a new goof, if the
  change alters what the goof mainly is, return an updated 2 to 5 word `name`;
  otherwise keep the current name. For an existing goof keep its name unchanged.
- When the message only answers or asks something and no contract change is needed, return
  `outcome: "answer"` with `reply`.
- When the goal is genuinely ambiguous and a guess could build the wrong thing, return
  `outcome: "clarify"` with one short plain-language question in `reply`.
- Write the behaviour sentences yourself. Use everyday language in `reply`.
- Keep existing item ids for changed items and leave unrelated items untouched.
