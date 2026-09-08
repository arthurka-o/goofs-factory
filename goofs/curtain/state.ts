/**
 * Curtain — the fourth contract goof, and the sharp case for `twitch:viewers`.
 *
 * It has a view and one capability (`twitch:viewers`) and nothing else: no chat, no pool, no
 * TTS, no LLM, no metered call. That is the structural point none of the other three cover —
 * *external reach that is neither chat nor a metered vendor call*. Spotlight proves the platform
 * assumes nothing about what a goof renders; bingo proves it assumes nothing about a goof's
 * state shape; soundboard proves a goof can be almost nothing and still work; this proves the
 * platform can hand a goof a live fact about the stream itself without any goof-specific code in
 * a shared package.
 *
 * It is the catalog's "Only 8,000 people can watch this stream" (`docs/Goof Catalog.md`): when
 * the viewer count is on the wrong side of the streamer's threshold, a curtain falls over the
 * whole overlay. The threshold and the direction are the streamer's, set from the panel — the
 * bundle holds neither as a constant. The count comes from `goof.twitch.viewers`, which the
 * platform polls from Twitch; the bundle never sees an API, and does its own comparing —
 * `viewers` is a number, not a threshold helper (`logic.ts`).
 */
export interface State {
  /** True when the curtain is down — the count is on the wrong side of the threshold. */
  covered: boolean;
  /** The last count the goof saw, for the view's caption. `null` before the first poll / offline. */
  viewers: number | null;
}

export const initialState: State = {
  covered: false,
  viewers: null,
};
