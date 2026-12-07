/**
 * The host installs the bridge into the view chunk at mount time; it is not a window global.
 * React context cannot cross the boundary: a view chunk carries its own React copy.
 */

export interface SpeechFrame {
  /** 0..1, RMS of the speaker's current audio, already decay-smoothed. */
  amplitude: number;
  speaking: boolean;
}

export interface AudioBridge {
  /** Fires per animation frame while the named speaker is audible, then once on silence. */
  subscribe(speaker: string, listener: (frame: SpeechFrame) => void): () => void;
}

const SILENT: SpeechFrame = { amplitude: 0, speaking: false };

let bridge: AudioBridge | null = null;

/** Called by the overlay host through the chunk's `mount()`. Not reachable from goof code. */
export function installAudioBridge(next: AudioBridge): void {
  bridge = next;
}

/** With no bridge installed, the listener fires once with a silent frame and unsubscribe is a no-op. */
export function subscribeToSpeaker(
  speaker: string,
  listener: (frame: SpeechFrame) => void
): () => void {
  if (!bridge) {
    listener(SILENT);
    return () => {};
  }
  return bridge.subscribe(speaker, listener);
}
