import { useEffect, useState, type ReactNode } from "react";
import type { AudioPlayerProps, WebcamFrameProps } from "@goofs/goof-sdk/props";
import { colorVar } from "../tokens.js";
import { radiusVar, styleVars } from "../utils.js";
import { useAudio } from "../hooks.js";
import { useOverlay } from "../context.js";

/** Capability the host must grant before a camera feed is rendered. */
export const WEBCAM_CAPABILITY = "webcam";

/** Proxy to the host audio engine. The iframe never touches WebAudio. */
export function AudioPlayer({
  cue,
  volume = 1,
  loop = false,
  autoplay = false,
  fadeMs = 0,
  onEnd,
  children,
}: AudioPlayerProps): ReactNode {
  const audio = useAudio();
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!autoplay) return;
    let cancelled = false;
    void audio.play(cue, { volume, loop, fadeMs }).then((result) => {
      if (cancelled) return;
      setPlaying(result.ok);
      setError(result.ok ? undefined : result.code);
      if (result.ok) onEnd?.();
    });
    return () => {
      cancelled = true;
    };
  }, [autoplay, audio, cue, volume, loop, fadeMs, onEnd]);

  const toggle = (): void => {
    if (playing) {
      void audio.stop(cue);
      setPlaying(false);
      return;
    }
    void audio.play(cue, { volume, loop, fadeMs }).then((result) => {
      setPlaying(result.ok);
      setError(result.ok ? undefined : result.code);
      if (result.ok) onEnd?.();
    });
  };

  return (
    <div className="gf-audio" data-playing={playing ? "1" : "0"} data-error={error}>
      <button className="gf-audio-button" type="button" onClick={toggle} aria-label={playing ? "stop" : "play"}>
        {playing ? "■" : "▶"}
      </button>
      <span className="gf-audio-cue">{cue}</span>
      {children}
    </div>
  );
}

/** Camera feed. It renders only with an explicit host capability grant. */
export function WebcamFrame({
  source,
  width = 320,
  height = 180,
  radius = "md",
  border = "border",
  mirror = false,
  placeholder,
  children,
}: WebcamFrameProps): ReactNode {
  const { bridge } = useOverlay();
  const granted = bridge.capabilities.includes(WEBCAM_CAPABILITY);
  const live = granted && !!source;

  return (
    <div
      className="gf-webcam"
      data-live={live ? "1" : "0"}
      data-empty={!live && placeholder == null ? "1" : "0"}
      data-mirror={mirror ? "1" : "0"}
      style={styleVars({
        "--gf-webcam-width": width + "px",
        "--gf-webcam-height": height + "px",
        "--gf-webcam-radius": radiusVar(radius),
        "--gf-webcam-border": border === false ? "transparent" : colorVar(border),
      })}
    >
      {granted && source ? (
        <video className="gf-webcam-video" src={source} width={width} height={height} muted playsInline autoPlay />
      ) : (
        <div className="gf-webcam-placeholder">{placeholder ?? null}</div>
      )}
      {children}
    </div>
  );
}
