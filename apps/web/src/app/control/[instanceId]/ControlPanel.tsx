"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";
import type {
  ChatMode,
  InstanceSnapshot,
  PanelMode,
  PlatformAction,
  RuntimeEvent,
} from "@goofs/types";
import type { StoredAsset } from "@/lib/asset-types";
import { ActionDeck, deckActions, deskControls } from "./ActionDeck";
import { OverlayPreview } from "./OverlayPreview";
import { Rail } from "./Rail";
import { VersionsAndChanges } from "./VersionsAndChanges";
import { G, GuideDock, GuideProvider, GuideToggle } from "./guide/Guide";

/**
 * The control desk.
 *
 * Laid out around one question: *what is on my stream right now*. The goof's own controls are
 * the widest thing on the page, because operating them is what a streamer does mid-broadcast
 * and a complex goof can declare a lot of them. The overlay preview sits in the rail as a
 * glance — small and muted by default; "Expand" widens the rail and grows the preview into it
 * in place, with the deck still operable beside it, rather than a modal that buries the
 * controls it exists to test. Everything configured once (the
 * OBS link, voices, goof settings) is in the rail; revision opens in its own drawer; the
 * diagnostics that used to greet you on load are a disclosure at the foot of the rail.
 *
 * The panel is still generic: it renders whatever the instance publishes and knows nothing
 * about any particular goof. Pointing this route at a different instance changes the whole desk
 * with no redeploy.
 */

interface LogLine {
  level: string;
  message: string;
  at: string;
}

export function ControlPanel({
  snapshot,
  overlayUrl,
  wsUrl,
  plumbingHref = null,
}: {
  snapshot: InstanceSnapshot;
  overlayUrl: string;
  wsUrl: string;
  /** Dev-only link into the plumbing pages. Null in production, and gated at the route too. */
  plumbingHref?: string | null;
}) {
  const instanceId = snapshot.instance.id;

  const [controls, setControls] = useState<ControlDescriptor[]>(snapshot.state.controls);
  const [values, setValues] = useState<Record<string, ControlValue>>(
    snapshot.instance.controlValues
  );
  const [running, setRunning] = useState(snapshot.running);
  // Two axes, both per instance. `panelMode` is the primary Live/Test switch and decides which
  // surface this panel shows; `chatMode` is which chat source the goof reads. `live` panel
  // pins `chatMode` to `live`; `test` reveals the rehearsal tooling and the source sub-switch.
  const [panelMode, setPanelMode] = useState<PanelMode>(snapshot.panelMode);
  const [chatMode, setChatMode] = useState<ChatMode>(snapshot.chatMode);
  const [goofState, setGoofState] = useState<unknown>(snapshot.state.data);
  const [pool, setPool] = useState(snapshot.state.pool);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Revision is a slow, deliberative task — describe a change, wait out a generation, pick a
  // version. It used to sit in the live column under the controls; it opens in a drawer now so
  // the desk stays about operating the goof that is on stream right now.
  const [reviseOpen, setReviseOpen] = useState(false);
  // "Expand" the preview: the rail column widens and the preview grows into it, in place, with
  // the deck still operable beside it — the layout for watching a control land while you test.
  const [previewWide, setPreviewWide] = useState(false);
  // Fetched only when the goof actually has an audio control, to back its clip picker.
  const [audioAssets, setAudioAssets] = useState<StoredAsset[]>([]);
  // A desk detached from the runtime is worse than an obviously broken one: presses still
  // reach the server, so the goof changes and the panel goes on showing the old board. The
  // streamer has to be able to see that, mid-stream, without opening a console.
  const [connected, setConnected] = useState(false);
  // Mirrored as state as well as a ref: the ref exists to reject out-of-order pushes without
  // re-rendering, but the version is also the one number that makes the broadcast throttle
  // visible, so the developer tab renders it.
  const [version, setVersion] = useState(snapshot.state.version);
  const versionRef = useRef(snapshot.state.version);

  const resync = useCallback(async () => {
    const res = await fetch(`/api/instances/${instanceId}/snapshot`, { cache: "no-store" });
    if (!res.ok) return;
    const body = (await res.json()) as { snapshot: InstanceSnapshot };
    applySnapshot(body.snapshot);
  }, [instanceId]);

  function applySnapshot(next: InstanceSnapshot) {
    setControls(next.state.controls);
    setValues(next.instance.controlValues);
    setRunning(next.running);
    setPanelMode(next.panelMode);
    setChatMode(next.chatMode);
    setGoofState(next.state.data);
    setPool(next.state.pool);
    setVersion(next.state.version);
    versionRef.current = next.state.version;
  }

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;

    const connect = () => {
      if (disposed) return;
      socket = new WebSocket(`${wsUrl}/goof/${instanceId}`);

      socket.addEventListener("open", () => {
        setConnected(true);
        void resync();
      });
      socket.addEventListener("close", () => {
        setConnected(false);
        if (!disposed) setTimeout(connect, 1000);
      });
      socket.addEventListener("message", (event) => {
        const message = JSON.parse(event.data as string) as RuntimeEvent;

        switch (message.type) {
          case "controls":
            // A goof may re-declare at any time — the panel is a view of the current
            // declaration, not of a list fixed when the page loaded.
            setControls(message.controls);
            break;
          case "state":
            if (message.version < versionRef.current) break;
            versionRef.current = message.version;
            setVersion(message.version);
            setGoofState(message.data);
            // The pool lives on the snapshot rather than the state push, so a change to it
            // only surfaces on a resync. Cheap, and it keeps the push envelope minimal.
            void resync();
            break;
          case "lifecycle":
            setRunning(message.running);
            break;
          case "log":
            setLogs((prev) =>
              [
                { level: message.level, message: message.message, at: message.at },
                ...prev,
              ].slice(0, 50)
            );
            break;
        }
      });
    };

    connect();
    return () => {
      disposed = true;
      socket?.close();
    };
  }, [instanceId, wsUrl, resync]);

  const dispatchControl = useCallback(
    async (controlId: string, value: ControlValue) => {
      setError(null);
      // Optimistic, so typing into a valued control doesn't wait on a round trip to show.
      setValues((prev) => ({ ...prev, [controlId]: value }));

      const res = await fetch(`/api/instances/${instanceId}/control`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ controlId, value }),
      });
      const body = (await res.json()) as { ok: boolean; error?: string; handled?: boolean };

      if (!body.ok) {
        setError(body.error ?? "Control dispatch failed");
        void resync();
        return;
      }
      if (body.handled === false) {
        setError(`Nothing is listening for "${controlId}".`);
      }

      /**
       * Pull the result of the press rather than waiting to be told about it.
       *
       * A goof's answer to a control is usually a *re-declaration* — bingo rebuilds its board
       * so the marks live in the descriptor list — and that only reaches the panel by push. So
       * with a dead socket a press worked, the goof changed, and the board sat there unmoved,
       * which reads exactly like a broken control. One GET per press is cheap next to a
       * streamer mid-segment believing their panel is dead.
       */
      void resync();
    },
    [instanceId, resync]
  );

  const platform = useCallback(
    async (action: PlatformAction) => {
      setError(null);
      const res = await fetch(`/api/instances/${instanceId}/platform`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(action),
      });
      const body = (await res.json()) as {
        ok: boolean;
        error?: string;
        snapshot?: InstanceSnapshot;
      };
      if (!body.ok) {
        setError(body.error ?? "Platform action failed");
        return;
      }
      if (body.snapshot) applySnapshot(body.snapshot);
    },
    [instanceId]
  );

  const refreshAudioAssets = useCallback(async () => {
    try {
      const res = await fetch("/api/assets?kind=audio");
      const body = (await res.json()) as { ok: boolean; assets?: StoredAsset[] };
      if (body.ok && body.assets) setAudioAssets(body.assets);
    } catch {
      /* the picker just stays empty; upload still works */
    }
  }, []);

  const upload = useCallback(
    async (file: File): Promise<string | null> => {
      const form = new FormData();
      form.set("file", file);
      const res = await fetch("/api/assets", { method: "POST", body: form });
      const body = (await res.json()) as {
        ok: boolean;
        asset?: StoredAsset;
        error?: string;
      };
      if (!body.ok || !body.asset) {
        setError(body.error ?? "Upload failed");
        return null;
      }
      if (body.asset.kind === "audio") void refreshAudioAssets();
      return body.asset.url;
    },
    [refreshAudioAssets]
  );

  /**
   * Number keys fire the deck, in declaration order. A streamer is usually playing something
   * while operating this, so the useful affordance is one that doesn't need the pointer.
   *
   * Image controls are skipped: they open a file picker, which is not a thing to trigger by
   * accident with a stray keystroke. Audio controls fire — a soundboard on the number row is
   * the point — but only once a clip is assigned.
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!running) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (!/^[1-9]$/.test(e.key)) return;

      const control = deckActions(controls)[Number(e.key) - 1];
      if (!control) return;

      if (control.kind === "button") {
        e.preventDefault();
        void dispatchControl(control.id, null);
      } else if (control.kind === "audio") {
        const url = values[control.id];
        if (typeof url !== "string" || url === "") return;
        e.preventDefault();
        void dispatchControl(control.id, url);
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [controls, running, dispatchControl, values]);

  const hasAudioControl = controls.some((c) => c.kind === "audio");
  useEffect(() => {
    if (hasAudioControl) void refreshAudioAssets();
  }, [hasAudioControl, refreshAudioAssets]);

  useEffect(() => {
    if (!reviseOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setReviseOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reviseOpen]);

  const liveSnapshot: InstanceSnapshot = {
    ...snapshot,
    running,
    panelMode,
    chatMode,
    instance: { ...snapshot.instance, controlValues: values },
    state: { ...snapshot.state, data: goofState, controls, pool, version },
  };

  return (
    <GuideProvider>
      {/* The tally pin hangs off the status group rather than the whole header: a pin anchors to
          its wrapper's corner, so wrapping the header put it on top of the Start/Stop pin. */}
      <header className="tally">
        <G id="tally" as="span" className="tally-status">
          <span className={running ? "tally-state on" : "tally-state"}>
            <span className="tally-dot" />
            {running ? "Running" : "Stopped"}
          </span>

          <span className="tally-name">
            <strong>{snapshot.definition.name}</strong>
            <span className="muted">v{snapshot.instance.pinnedVersion}</span>
          </span>

          {/* The highest-stakes switch on the page — getting it wrong means testing in front of
              an audience — so it is the switch itself up here, not a badge reporting its state
              from a tab away. Live is the default surface; Test reveals the rehearsal deck and
              a second switch for reading fabricated chat or the real channel. */}
          <G id="chatmode" as="span" className="tally-chatswitch">
            <span className="seg seg-sm">
              <button
                className={panelMode === "live" ? "seg-on" : ""}
                onClick={() => void platform({ type: "setPanelMode", mode: "live" })}
              >
                Live
              </button>
              <button
                className={panelMode === "test" ? "seg-on" : ""}
                onClick={() => void platform({ type: "setPanelMode", mode: "test" })}
              >
                Test
              </button>
            </span>

            {panelMode === "test" ? (
              <span className="seg seg-sm">
                <button
                  className={chatMode === "dry" ? "seg-on" : ""}
                  onClick={() => void platform({ type: "setChatMode", mode: "dry" })}
                >
                  Simulated chat
                </button>
                <button
                  className={chatMode === "live" ? "seg-on seg-live" : ""}
                  onClick={() => void platform({ type: "setChatMode", mode: "live" })}
                >
                  Live chat
                </button>
              </span>
            ) : null}

            {chatMode === "live" ? (
              <span className="tally-chat unproven">
                {panelMode === "live" ? "live · unproven" : "real chat · unproven"}
              </span>
            ) : null}
          </G>

          {connected ? null : (
            <span className="tally-chat unproven">reconnecting · panel may be stale</span>
          )}
        </G>

        <span className="tally-actions">
          <button className="btn-quiet" onClick={() => setReviseOpen(true)}>
            Revise
          </button>
          {plumbingHref ? (
            <a className="btn-quiet" href={plumbingHref}>
              Plumbing
            </a>
          ) : null}
          <GuideToggle />
          <G id="startstop" as="span">
            {running ? (
              <button onClick={() => void platform({ type: "stop" })}>Stop</button>
            ) : (
              <button className="primary" onClick={() => void platform({ type: "start" })}>
                Start goof
              </button>
            )}
          </G>
        </span>
      </header>

      {error ? <div className="error">{error}</div> : null}

      <div className={previewWide ? "desk desk-preview-wide" : "desk"}>
        <div className="desk-main">
          <G id="controls" as="section" className="card">
            <div className="card-head">
              <h2>Controls</h2>
              <span className="muted">published by the goof</span>
            </div>
            <div className="card-body">
              <ActionDeck
                controls={deskControls(controls)}
                values={values}
                disabled={!running}
                onDispatch={(id, v) => void dispatchControl(id, v)}
                onUpload={upload}
                audioAssets={audioAssets}
              />
              {/* `dispatch` explains what a press does, so it anchors to the line about
                  pressing — not to the container the deck's own pin already sits in. */}
              <G id="dispatch" as="div" className="hint-row">
                <p className="muted hint">
                  {running
                    ? "Press 1–9 to fire an action without looking away."
                    : "Start the goof to use its controls."}
                </p>
              </G>
            </div>
          </G>
        </div>

        <div className="rail-col">
          <G id="preview">
            <OverlayPreview
              instanceId={instanceId}
              overlayToken={snapshot.instance.overlayToken}
              running={running}
              wide={previewWide}
              onToggleWide={() => setPreviewWide((w) => !w)}
            />
          </G>

          <Rail
            snapshot={liveSnapshot}
            panelMode={panelMode}
            chatMode={chatMode}
            running={running}
            controls={controls}
            values={values}
            goofState={goofState}
            logs={logs}
            overlayUrl={overlayUrl}
            onPlatform={(action) => void platform(action)}
            onDispatch={(id, v) => void dispatchControl(id, v)}
            onUpload={upload}
          />
        </div>
      </div>

      {reviseOpen ? (
        <div
          className="drawer-scrim"
          onClick={(e) => {
            if (e.target === e.currentTarget) setReviseOpen(false);
          }}
        >
          <aside
            className="drawer"
            role="dialog"
            aria-modal
            aria-label="Revise this goof"
          >
            <header className="drawer-head">
              <h2>Revise this goof</h2>
              <button
                className="drawer-close"
                onClick={() => setReviseOpen(false)}
                aria-label="Close"
              >
                ×
              </button>
            </header>
            <div className="drawer-body">
              <VersionsAndChanges
                instanceId={instanceId}
                onChanged={() => void resync()}
              />
            </div>
          </aside>
        </div>
      ) : null}

      <GuideDock />
    </GuideProvider>
  );
}
