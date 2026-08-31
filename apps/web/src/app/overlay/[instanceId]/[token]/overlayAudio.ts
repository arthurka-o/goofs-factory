import type { AudioBridge, SpeechFrame } from "@goofs/overlay-primitives";
import { readNumericToken } from "@goofs/overlay-primitives";

/**
 * The platform's audio graph, and the reason a goof never handles an audio URL.
 *
 * One analyser per *speaker*, not one globally: several voices may play at once, and each
 * bound component has to move to its own voice rather than to a summed amplitude. Keeping
 * this here rather than in generated view code is what makes consistent TTS presentation a
 * property of the system instead of something each generated goof is trusted to get right.
 *
 * Autoplay policy is handled here too. Browsers block audio without a user gesture; OBS's
 * Browser Source can be configured to allow it, but a streamer previewing the overlay URL in
 * Chrome would otherwise get silence and no explanation — a confusing failure with nothing
 * to do with the goof.
 */
export class OverlayAudio implements AudioBridge {
  private context: AudioContext | null = null;
  private listeners = new Map<string, Set<(frame: SpeechFrame) => void>>();
  private channels = new Map<string, Channel>();
  private smoothing = 0.7;

  constructor(private readonly themeRoot: () => Element | null) {}

  subscribe(speaker: string, listener: (frame: SpeechFrame) => void): () => void {
    let set = this.listeners.get(speaker);
    if (!set) {
      set = new Set();
      this.listeners.set(speaker, set);
    }
    set.add(listener);
    listener({ amplitude: 0, speaking: false });
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(speaker);
    };
  }

  /** Resumes a suspended context. Wired to the first user gesture on the page. */
  async resume(): Promise<void> {
    if (this.context?.state === "suspended") await this.context.resume();
  }

  isBlocked(): boolean {
    return this.context?.state === "suspended";
  }

  /**
   * `opts.onEnded` fires exactly once, whenever this line stops for any reason: played out,
   * superseded by a newer line for the same speaker, refused by autoplay policy, or failed to
   * load. The runtime treats all four the same — the line is over — and a caller sequencing a
   * cast must be released by every one of them, not only the happy path.
   *
   * `opts.gain` (0–1, default 1) and `opts.loop` come from goof-triggered playback: a hot clip
   * that would bury a TTS line at unity, or a music bed held open until an explicit stop. A
   * looping element never fires `ended`, so a looped channel is only freed by {@link
   * stopChannel} or by a newer clip on the same channel.
   */
  async play(
    speaker: string,
    audioUrl: string,
    opts?: { gain?: number; loop?: boolean; onEnded?: () => void }
  ): Promise<void> {
    const context = this.ensureContext();

    // One in flight per speaker, matching the runtime's own drop policy: a newer line
    // replaces whatever that speaker was still saying.
    this.channels.get(speaker)?.stop();

    const element = new Audio();
    // Required for the analyser to see samples from another origin rather than zeros.
    element.crossOrigin = "anonymous";
    element.src = audioUrl;
    element.loop = opts?.loop ?? false;
    // Detached media elements are collectable while their `play()` is still pending, and Chrome
    // rejects that promise with "the media was removed from the document" — which the catch
    // below then mistakes for a refused autoplay and drops the line. Silent, and invisible for
    // as long as the only TTS provider was itself silent. Keeping the element in the document
    // is what makes playback survive; it is hidden because the overlay is a video source and
    // must never show a transport control.
    element.hidden = true;
    element.style.display = "none";
    document.body.appendChild(element);

    const source = context.createMediaElementSource(element);
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;

    // The analyser is a pass-through; gain sits after it so the RMS the animation reads is the
    // clip's own level, not the attenuated one — a music bed at 0.2 still moves a bound avatar
    // as much as the clip warrants. A unity gain node is cheap enough to always insert.
    const gainNode = context.createGain();
    gainNode.gain.value = opts?.gain ?? 1;
    source.connect(analyser);
    analyser.connect(gainNode);
    gainNode.connect(context.destination);

    const channel = new Channel(
      element,
      analyser,
      this.smoothing,
      (frame) => this.emit(speaker, frame),
      () => {
        // Only clear the map when this channel is still the current one: a superseding line
        // stops its predecessor *before* taking the slot, and deleting unconditionally would
        // evict the new channel the moment the old one finished tearing down.
        if (this.channels.get(speaker) === channel) this.channels.delete(speaker);
        opts?.onEnded?.();
      }
    );
    this.channels.set(speaker, channel);

    try {
      await element.play();
      // The per-frame RMS loop only feeds bound components. A soundboard clip has nothing
      // bound to it, so skip the loop entirely — the audio is already routed to the
      // destination above, and this is playing inside the machine encoding the video.
      if ((this.listeners.get(speaker)?.size ?? 0) > 0) channel.start();
    } catch {
      // Autoplay refused. The page's gesture handler will resume the context; dropping this
      // one line is better than stacking up audio that fires all at once later.
      channel.stop();
    }
  }

  /**
   * Ends whatever is playing on a channel — a goof calling `goof.audio.stop`, which for a
   * non-looping clip that already finished is a no-op. Runs the channel's own teardown, so a
   * bound component snaps back to rest exactly as it would at a natural end.
   */
  stopChannel(speaker: string): void {
    this.channels.get(speaker)?.stop();
  }

  dispose(): void {
    for (const channel of this.channels.values()) channel.stop();
    this.channels.clear();
    this.listeners.clear();
    void this.context?.close();
    this.context = null;
  }

  private ensureContext(): AudioContext {
    if (!this.context) {
      this.context = new AudioContext();
      const root = this.themeRoot();
      // Smoothing is a motion token, so how speech looks is themeable rather than baked in.
      if (root) this.smoothing = readNumericToken(root, "motion-speak-smoothing", 0.7);
    }
    return this.context;
  }

  private emit(speaker: string, frame: SpeechFrame): void {
    for (const listener of this.listeners.get(speaker) ?? []) listener(frame);
  }
}

/** One speaker's playback: RMS per frame, decay-smoothed so motion doesn't jitter. */
class Channel {
  private raf = 0;
  private amplitude = 0;
  // Explicitly backed by an ArrayBuffer: getByteTimeDomainData rejects a SharedArrayBuffer view.
  private data: Uint8Array<ArrayBuffer>;
  private stopped = false;

  constructor(
    private readonly element: HTMLAudioElement,
    private readonly analyser: AnalyserNode,
    private readonly smoothing: number,
    private readonly emit: (frame: SpeechFrame) => void,
    private readonly onDone: () => void
  ) {
    this.data = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    element.addEventListener("ended", () => this.stop());
    element.addEventListener("error", () => this.stop());
  }

  start(): void {
    const tick = () => {
      if (this.stopped) return;
      this.analyser.getByteTimeDomainData(this.data);

      let sumSquares = 0;
      for (const value of this.data) {
        const centered = (value - 128) / 128;
        sumSquares += centered * centered;
      }
      const rms = Math.sqrt(sumSquares / this.data.length);

      this.amplitude = this.amplitude * this.smoothing + rms * (1 - this.smoothing);
      this.emit({ amplitude: this.amplitude, speaking: true });

      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    cancelAnimationFrame(this.raf);
    this.element.pause();
    this.element.remove();
    // Snap back rather than letting the decay trail off after the audio is already gone.
    this.emit({ amplitude: 0, speaking: false });
    this.onDone();
  }
}
