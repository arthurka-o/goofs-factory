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
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [blocked, setBlocked] = useState(false);

  /**
   * All of this is refs rather than state on purpose. The view chunk owns its own React
   * root, so pushing a goof's state through *this* component's render would be a second,
   * pointless reconciliation on every push — inside an OBS Browser Source that is
   * re-rendering on the same machine encoding the video.
   */
  const stateRef = useRef<unknown>(initialState);
  const versionRef = useRef(initialVersion);
  const controlsRef = useRef(initialControls);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    const audio = new OverlayAudio(() => containerRef.current);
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
      socket = new WebSocket(`${wsUrl}/goof/${instanceId}`);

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
          // A clip for an audio control — pressed on the panel, or triggered by the goof
          // itself (`goof.audio.play`), which is the only source of `gain`/`loop`. Same
          // platform-owned playback path as speech, minus the analyser subscription and the
          // end report. One channel per control, so a repeat restarts that clip while
          // different controls overlap.
          void audio.play(`sfx:${message.controlId}`, message.url, {
            gain: message.gain,
            loop: message.loop,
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
          // The goof asked for text to be spoken as a speaker; everything from here is ours.
          //
          // The report back up the socket is the only thing this page ever sends. It exists
          // because the runtime cannot know when a line stopped — it hands out audio and
          // hears nothing — so a goof sequencing a cast had to guess at a duration. The
          // socket may be gone by the time a line ends (OBS reloads its source mid-sentence),
          // which is why the runtime treats a missing report as ordinary and falls back to
          // its own estimate rather than waiting.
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
        const chunk = (await import(
          /* webpackIgnore: true */ /* turbopackIgnore: true */ `/overlay/${instanceId}/${token}/view/${bundleHash}`
        )) as ViewChunk;
        if (disposed) return;

        // The audio bridge is handed to the chunk here — capability passing at the view layer.
        handle = chunk.mount(container, { audio });
        draw();
        connect();
      })();
    } else {
      // No view chunk was ever emitted (a soundboard). Nothing to mount; the socket is still
      // the point, since a press on an audio control arrives over it.
      connect();
    }

    const unblock = () => {
      void audio.resume().then(() => setBlocked(audio.isBlocked()));
    };
    window.addEventListener("pointerdown", unblock);
    window.addEventListener("keydown", unblock);

    return () => {
      disposed = true;
      window.removeEventListener("pointerdown", unblock);
      window.removeEventListener("keydown", unblock);
      socket?.close();
      handle?.unmount();
      audio.dispose();
    };
  }, [instanceId, token, bundleHash, hasView, wsUrl]);

  return (
    <>
      <div ref={containerRef} style={{ position: "fixed", inset: 0 }} />
      {blocked ? (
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
