/**
 * Soundboard — the third contract goof, and the sharp case for the `audio` control kind.
 *
 * It has no state, no view, no capability, and a `logic.ts` that only declares its controls.
 * That is not laziness — it is the whole point. Pressing an `audio` control plays its assigned
 * clip through the platform's audio path, so a goof whose entire job is "twelve pads that play
 * sounds" has nothing left to write. Spotlight proves the platform assumes nothing about what a
 * goof *renders*; bingo proves it assumes nothing about a goof's *state shape*; this proves a
 * goof can be almost nothing at all and still work.
 *
 * The clips themselves are not here. Each pad is a slot; the streamer assigns a sound from
 * their asset library in the panel, and the assignment persists on the instance like any other
 * valued control — so two streamers run this one definition with entirely different boards.
 */
export type State = Record<string, never>;

export const initialState: State = {};
