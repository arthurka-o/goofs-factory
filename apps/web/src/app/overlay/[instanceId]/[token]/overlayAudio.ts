import type { AudioBridge, SpeechFrame } from "@goofs/overlay-primitives";
import { readNumericToken } from "@goofs/overlay-primitives";

/** Browsers block audio without a user gesture; OBS Browser Source can be configured to allow it, but a Chrome preview of the overlay URL gets silence. */
export class OverlayAudio implements AudioBridge {
  private context: AudioContext | null = null;
  /** Every channel routes through this on its way to the speakers; the preview mute toggle
   *  works by taking it to zero rather than by suspending the context. */
  private masterGain: GainNode | null = null;
  private muted = false;
  private listeners = new Map<string, Set<(frame: SpeechFrame) => void>>();
  private channels = new Map<string, Channel>();
  private smoothing = 0.7;

  constructor(
    private readonly themeRoot: () => Element | null,
    /** Mute by zeroing master gain, not by suspending the context: suspension freezes lines and replays them on unmute. */
    private readonly startMuted = false
  ) {}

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

  /** Set the gain before the await: a resume() with no gesture can stay pending forever, so code after it may never run. */
  async unlock(): Promise<boolean> {
    this.muted = false;
    this.ensureContext();
    this.rampMaster(1);
    if (this.context?.state === "suspended") await this.context.resume().catch(() => {});
    return this.audible;
  }

  /** resume() is not awaited here: without a gesture it can hang and fire the mute ramp after a later unmute. */
  async mute(): Promise<void> {
    this.muted = true;
    const context = this.ensureContext();
    if (context.state === "suspended") void context.resume().catch(() => {});
    this.rampMaster(0);
  }

  /** Short ramp rather than a step, so a mute or unmute mid-line doesn't click. */
  private rampMaster(value: number): void {
    const gain = this.masterGain?.gain;
    if (!gain || !this.context) return;
    const now = this.context.currentTime;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(value, now + 0.02);
  }

  isBlocked(): boolean {
    return this.context?.state === "suspended";
  }

  /** Whether a line would actually be heard right now. Drives the preview's mute chip. */
  get audible(): boolean {
    return !this.muted && this.context?.state === "running";
  }

  /** `opts.onEnded` fires exactly once for every way a line ends — played out, superseded, refused, failed — not just the happy path. */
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
    // Keep the element in the document: a detached media element can be collected while play() is pending and Chrome rejects the promise.
    element.hidden = true;
    element.style.display = "none";
    document.body.appendChild(element);

    const source = context.createMediaElementSource(element);
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;

    // Gain must sit after the analyser so the RMS driving animations reflects the clip's own level, not the attenuated one.
    const gainNode = context.createGain();
    gainNode.gain.value = opts?.gain ?? 1;
    source.connect(analyser);
    analyser.connect(gainNode);
    // Through the master gain, not straight to the speakers — that node is the preview's mute.
    gainNode.connect(this.masterGain ?? context.destination);

    const channel = new Channel(
      element,
      analyser,
      this.smoothing,
      (frame) => this.emit(speaker, frame),
      () => {
        // Delete the map entry only if this channel is still current; a superseding line's teardown would otherwise evict the new one.
        if (this.channels.get(speaker) === channel) this.channels.delete(speaker);
        opts?.onEnded?.();
      }
    );
    this.channels.set(speaker, channel);

    try {
      await element.play();
      // The per-frame RMS loop only feeds bound components; with no listeners, skip it — the clip still plays to the destination.
      if ((this.listeners.get(speaker)?.size ?? 0) > 0) channel.start();
    } catch {
      // Autoplay refused. The page's gesture handler will resume the context; dropping this
      // one line is better than stacking up audio that fires all at once later.
      channel.stop();
    }
  }

  stopChannel(speaker: string): void {
    this.channels.get(speaker)?.stop();
  }

  dispose(): void {
    for (const channel of this.channels.values()) channel.stop();
    this.channels.clear();
    this.listeners.clear();
    void this.context?.close();
    this.context = null;
    this.masterGain = null;
  }

  private ensureContext(): AudioContext {
    if (!this.context) {
      this.context = new AudioContext();
      this.muted = this.startMuted;
      const master = this.context.createGain();
      master.gain.value = this.muted ? 0 : 1;
      master.connect(this.context.destination);
      this.masterGain = master;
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
