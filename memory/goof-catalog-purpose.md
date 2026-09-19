`docs/Goof Catalog.md` is meant to be a catalog of **actual goofs DougDoug has already done**, each with a link to the specific video and an exact description of what the goof really was. It is not a place to invent plausible-sounding generic goofs.

**Why:** the catalog's job is to be evidence. Evaluating real goofs is how the team finds which primitives are missing from the platform. Made-up or genericized entries can't do that — a previous session genericized the entries and destroyed the point.

**How to apply:** every entry needs a verified DougDoug video link (verify via `curl "https://www.youtube.com/oembed?url=...&format=json"` and check `author_name` — never reconstruct a YouTube URL from memory). Describe the goof as it actually ran in the video. Note that DougDoug has several channels: `DougDoug` (main), `DougDougDoug`, `DougDougDougDoug` (VODs), `DougDoug: Lost Levels`, `DougDoug Clips`. See [goof-catalog-implementation-notes](goof-catalog-implementation-notes.md).
