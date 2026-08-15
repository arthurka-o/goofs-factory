/**
 * Viewer spotlight — the MVP goof. A randomly chosen viewer gets visual and audio presence
 * on stream: their picture and name on the overlay, and their chat messages spoken aloud.
 *
 * Note what is *not* in here: no `audioUrl`, no `speaking` flag. Audio is the platform's end
 * to end — the goof asks for text to be spoken as a named speaker and the platform handles
 * delivery, playback, and the audio-reactive animation.
 */
export interface State {
  selected: { userId: string; displayName: string } | null;
  imageUrl: string | null;
  /** Purely so the overlay can caption what is currently being said. */
  lastSpoken: string | null;
}

export const initialState: State = {
  selected: null,
  imageUrl: null,
  lastSpoken: null,
};
