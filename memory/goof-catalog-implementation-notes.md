When writing the "how it's implemented" part of a goof entry, describe it in **our** architecture's terms — overlay / backend / control panel, composed from our primitives. Do not lift or follow DougDoug's own implementation.

**Why:** the user's words — "don't use DougDoug code. You can use it to check what was he doing but you're creating code much better." His stack is one-off Python (pyautogui keyboard injection, OBS websockets, local Whisper) built for a single streamer on one machine. Ours is multi-tenant, sandboxed, LLM-generated from primitives. Copying his shape would import constraints we don't have.

**How to apply:** use his videos and repos only as evidence of *what the goof was and how it behaved*. Then write the implementation as it would work on our platform. See [goof-catalog-purpose](goof-catalog-purpose.md).
