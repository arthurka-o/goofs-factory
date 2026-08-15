/**
 * The seam between the platform's audio graph and a speaking component.
 *
 * Audio is the platform's end to end: a goof asks for text to be spoken as a named speaker,
 * and delivery, playback, autoplay policy, channel concurrency and the analyser graph are
 * all ours. A view binds a component to a speaker name; it never touches an audio URL and
 * never wires up Web Audio itself.
 *
 * The bridge is installed *into the view chunk* by the host at mount time, rather than being
 * read off a window global or passed through React context. Context cannot cross the
 * boundary — a view chunk carries its own React copy so its hooks work — and a window global
 * would be an ambient registry of exactly the kind the backend contract rejects. Handing it
 * in at mount keeps the same capability-passing shape on both sides of the product.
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

/**
 * Subscribes to a speaker. Returns a no-op unsubscribe when no bridge is installed, so a
 * view renders statically anywhere it is mounted without audio — a control panel preview, a
 * test, or a host that hasn't finished starting its AudioContext.
 */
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
