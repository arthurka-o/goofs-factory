import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * One token, and it is the one the whole goof exists to hold honest.
 *
 * `twitch:viewers` is the polled viewer count behind `goof.twitch.viewers`. Before this token
 * existed, a goof whose entire input is the stream's own state could only declare `[]` — bingo's
 * *I reach for nothing external* — which is the exact opposite of the truth (`docs/Platforms.md`,
 * `docs/Contract Dry-Run.md`). Reading the count is external reach, so it is declared, the same
 * way spotlight declares `chat:read`.
 *
 * Note what is absent: no `twitch:events`. This goof watches a number, not a raid or a sub.
 */
export const capabilities: GoofCapabilityManifest = ["twitch:viewers"];
