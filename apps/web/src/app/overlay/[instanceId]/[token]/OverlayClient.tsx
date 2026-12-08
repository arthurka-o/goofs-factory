"use client";

import { useEffect, useRef, useState } from "react";
import type { ControlValue } from "@goofs/goof-sdk";
import type { RuntimeEvent } from "@goofs/types";
import { OverlayAudio } from "./overlayAudio";

/** What a compiled view chunk exports. Synthesized by the runtime's loader, not by the goof. */
interface ViewChunk {
  mount(
    container: HTMLElement,
    options: { audio: OverlayAudio }
  ): {
    render(props: { state: unknown; controls: Record<string, ControlValue> }): void;
    unmount(): void;
  };
}

export function OverlayClient({
  instanceId,
  token,
  bundleHash,
  hasView,
  initialState,
  initialVersion,
  initialControls,
  wsUrl,
  preview = false,
}: {
  instanceId: string;
  token: string;
  bundleHash: string;
  /** False for a goof with no `view.tsx` — a soundboard. The host still connects for `audio`
   *  events, it just mounts nothing. */
  hasView: boolean;
  initialState: unknown;
  initialVersion: number;
  initialControls: Record<string, ControlValue>;
  wsUrl: string;
  /**
   * preview is true only for the panel's own ?preview=1 URL, never an OBS Browser Source.
   * Preview starts muted; unblocking is the panel's mute toggle, not click-anywhere.
   */
  preview?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<OverlayAudio | null>(null);
  const [blocked, setBlocked] = useState(false);
  /** The view chunk could not be loaded: the bundle is gone or the runtime is restarting. */
  const [failed, setFailed] = useState(false);

  /** Keep goof state in refs, not React state — the view chunk owns its own root, so state here reconciles twice per push. */
  const stateRef = useRef<unknown>(initialState);
  const versionRef = useRef(initialVersion);
  const controlsRef = useRef(initialControls);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    const audio = new OverlayAudio(() => containerRef.current, preview);
    audioRef.current = audio;
    // Arm the preview muted — bring the (silent) graph up now so its clock is already running
    // when a line arrives, and unmuting lands at the live position instead of replaying.
    if (preview) void audio.mute();
    let handle: ReturnType<ViewChunk["mount"]> | null = null;
    let socket: WebSocket | null = null;

    const draw = () => {
      handle?.render({ state: stateRef.current, controls: controlsRef.current });
    };

    /** Snapshot first, then subscribe — OBS reloads its source, so push-only sync can't work. */
    const resync = async () => {
      try {
        const res = await fetch(`/overlay/${instanceId}/${token}/snapshot`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const body = (await res.json()) as {
          snapshot: {
            state: { data: unknown; version: number };
            instance: { controlValues: Record<string, ControlValue> };
          };
        };
        if (disposed) return;
        // Discard a snapshot older than a push that already landed.
        if (body.snapshot.state.version >= versionRef.current) {
          stateRef.current = body.snapshot.state.data;
          versionRef.current = body.snapshot.state.version;
        }
        controlsRef.current = body.snapshot.instance.controlValues;
        draw();
      } catch {
        /* the socket is the primary path; a failed resync is not fatal */
      }
    };

    const connect = () => {
      if (disposed) return;
      // The token is in the path: the runtime refuses a socket that cannot show it.
      socket = new WebSocket(`${wsUrl}/goof/${instanceId}/${token}`);

      socket.addEventListener("open", () => void resync());
      socket.addEventListener("close", () => {
        if (!disposed) setTimeout(connect, 1000);
      });
      socket.addEventListener("message", (event) => {
        const message = JSON.parse(event.data as string) as RuntimeEvent;

        if (message.type === "state") {
          if (message.version < versionRef.current) return;
          versionRef.current = message.version;
          stateRef.current = message.data;
          draw();
          return;
        }
        if (message.type === "audio") {
          const { id } = message;
          void audio.play(`sfx:${message.controlId}`, message.url, {
            gain: message.gain,
            loop: message.loop,
            onEnded: () => {
              if (socket?.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ type: "audioEnded", clipId: id }));
              }
            },
          });
          setBlocked(audio.isBlocked());
          return;
        }
        if (message.type === "audioStop") {
          // The goof ended a clip it started — a looping music bed, most likely.
          audio.stopChannel(`sfx:${message.controlId}`);
          return;
        }
        if (message.type === "speech") {
          // The socket may be gone when a line ends (OBS reloads mid-sentence); the runtime falls back to its own duration estimate.
          const { speechId } = message;
          void audio.play(message.speaker, message.audioUrl, {
            onEnded: () => {
              if (socket?.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ type: "speechEnded", speechId }));
              }
            },
          });
          setBlocked(audio.isBlocked());
        }
      });
    };

    if (hasView) {
      void (async () => {
        try {
          const chunk = (await import(
            /* webpackIgnore: true */ /* turbopackIgnore: true */ `/overlay/${instanceId}/${token}/view/${bundleHash}`
          )) as ViewChunk;
          if (disposed) return;

          // The audio bridge is handed to the chunk here — capability passing at the view layer.
          handle = chunk.mount(container, { audio });
          draw();
        } catch {
          // A bundle that cannot be fetched leaves OBS showing nothing, with no clue why.
          if (disposed) return;
          setFailed(true);
        }
      })();
    }
    // The socket is the point whether or not the view mounted: a soundboard has no view, and a
    // failed chunk still has to deliver audio and state.
    connect();

    const unblock = () => {
      void audio.resume().then(() => setBlocked(audio.isBlocked()));
    };
    // Preview: the panel's mute toggle owns unmuting, so no click-anywhere-to-unblock listener.
    // OBS or a direct tab: a click is required to satisfy browser autoplay policy.
    if (!preview) {
      window.addEventListener("pointerdown", unblock);
      window.addEventListener("keydown", unblock);
    }

    return () => {
      disposed = true;
      window.removeEventListener("pointerdown", unblock);
      window.removeEventListener("keydown", unblock);
      socket?.close();
      handle?.unmount();
      audio.dispose();
      audioRef.current = null;
    };
  }, [instanceId, token, bundleHash, hasView, wsUrl, preview]);

  /** Preview only: reports the real audio state to the panel over postMessage, so the toggle can't claim audio is on when the browser refused. */
  useEffect(() => {
    if (!preview) return;

    // Always the real state, never a guess.
    const report = () => {
      const audible = audioRef.current?.audible ?? false;
      (window as unknown as { __previewAudioState?: string }).__previewAudioState = audible
        ? "unmuted"
        : "muted";
      window.parent?.postMessage({ type: "goofs:preview-audio-state", muted: !audible }, "*");
    };

    // Arm muted on load and report once it has settled. Idempotent with the `audio.mute()` the
    // mount effect already fired.
    void (audioRef.current?.mute() ?? Promise.resolve()).then(report);

    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; muted?: boolean } | null;
      if (!data || data.type !== "goofs:preview-audio") return;
      const audio = audioRef.current;
      if (!audio) return;
      void (data.muted ? audio.mute() : audio.unlock()).then(report);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [preview]);

  return (
    <>
      <div ref={containerRef} style={{ position: "fixed", inset: 0 }} />
      {failed ? (
        <div
          style={{
            position: "fixed",
            bottom: 8,
            left: 8,
            right: 8,
            padding: "6px 10px",
            borderRadius: 6,
            background: "rgba(0,0,0,0.7)",
            color: "#fff",
            font: "500 13px system-ui, sans-serif",
          }}
        >
          This overlay could not load. Reload the source in OBS.
        </div>
      ) : null}
      {!preview && blocked ? (
        <div
          style={{
            position: "fixed",
            top: 8,
            left: 8,
            padding: "6px 10px",
            borderRadius: 6,
            background: "rgba(0,0,0,0.7)",
            color: "#fff",
            font: "500 13px system-ui, sans-serif",
          }}
        >
          Click anywhere to enable audio (not needed in OBS)
        </div>
      ) : null}
    </>
  );
}
