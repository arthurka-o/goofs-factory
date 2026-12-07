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
import type { ChatMessage } from "@goofs/goof-sdk";

/** The take-progress events for the run currently on screen. */
export type TakeEvent = Extract<RuntimeEvent, { type: "take" }>;
import type { AssetKind, StoredAsset } from "@/lib/asset-types";
import { ActionDeck, deckActions, deskControls } from "./ActionDeck";
import { OverlayPreview } from "./OverlayPreview";
import { DevPane, SetupPane, SpendTally, type LogLine } from "./Panes";
import { TwitchChat, type ActiveTake } from "./TwitchChat";
import { VersionsAndChanges } from "./VersionsAndChanges";
import { G, GuideDock, GuideProvider, GuideToggle } from "./guide/Guide";
import { expectsListener } from "./controlListeners";

const DRAWER_LABEL = {
  revise: "Ask for a change",
  setup: "Setup",
  developer: "Developer",
} as const;

export function ControlPanel({
  snapshot,
  overlayUrl,
  wsUrl,
}: {
  snapshot: InstanceSnapshot;
  overlayUrl: string;
  wsUrl: string;
}) {
  const instanceId = snapshot.instance.id;

  const [controls, setControls] = useState<ControlDescriptor[]>(snapshot.state.controls);
  const [values, setValues] = useState<Record<string, ControlValue>>(
    snapshot.instance.controlValues
  );
  const [running, setRunning] = useState(snapshot.running);
  // Live panel mode pins chatMode to live; test mode reveals the rehearsal tooling and the chat source switch.
  const [panelMode, setPanelMode] = useState<PanelMode>(snapshot.panelMode);
  const [chatMode, setChatMode] = useState<ChatMode>(snapshot.chatMode);
  // Rehearsal: this goof's takes, whether filler is on, and the take in flight. Chat messages
  // and take progress arrive over the socket, not the snapshot.
  const [rehearsal, setRehearsal] = useState(snapshot.rehearsal);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [takeEvents, setTakeEvents] = useState<TakeEvent[]>([]);
  // The take the panel is showing — kept after it finishes so its result stays on screen until
  // dismissed. `rehearsal.playing` from the snapshot only says whether one is *running*.
  const [activeTake, setActiveTake] = useState<ActiveTake | null>(null);
  // Switching to live chat waits on Twitch confirming a new EventSub subscription — seconds the first time, ms after.
  // The pending flag is delayed so it only marks the slow path.
  const [switchingMode, setSwitchingMode] = useState(false);
  const [goofState, setGoofState] = useState<unknown>(snapshot.state.data);
  const [pool, setPool] = useState(snapshot.state.pool);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<null | "revise" | "setup" | "developer">(null);
  // "Expand" the preview: the rail column widens and the preview grows into it, in place, with
  // the deck still operable beside it — the layout for watching a control land while you test.
  const [previewWide, setPreviewWide] = useState(false);
  // Fetched only when the goof actually has an audio control, to back its clip picker.
  const [audioAssets, setAudioAssets] = useState<StoredAsset[]>([]);
  const [imageAssets, setImageAssets] = useState<StoredAsset[]>([]);
  // A dead socket still lets presses reach the server: the goof changes while the panel shows a stale board, so keep the connection state visible.
  const [connected, setConnected] = useState(false);
  const [version, setVersion] = useState(snapshot.state.version);
  const versionRef = useRef(snapshot.state.version);
  // Usage is not socket-pushed; it rides the snapshot and refreshes on the resync after each press.
  const [usage, setUsage] = useState(snapshot.usage);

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
    setUsage(next.usage);
    setRehearsal(next.rehearsal);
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
          case "chat":
            setMessages((prev) => [...prev, message.message].slice(-120));
            break;
          case "take":
            setTakeEvents((prev) => [...prev, message]);
            // `rehearsal.playing` clears on `done`, and the take's own resetState changed the
            // board — both only reach us on a resync.
            if (message.phase === "done") void resync();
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
      if (body.handled === false && expectsListener(controls, controlId)) {
        setError(`Nothing is listening for "${controlId}".`);
      }
      void resync();
    },
    [instanceId, resync, controls]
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

  const switchMode = useCallback(
    async (action: PlatformAction) => {
      // Held back ~250ms: a fast toggle resolves first and the spinner never appears, so an
      // already-established connection switches instantly, as it did before.
      const slow = setTimeout(() => setSwitchingMode(true), 250);
      try {
        await platform(action);
      } finally {
        clearTimeout(slow);
        setSwitchingMode(false);
      }
    },
    [platform]
  );

  const refreshAssets = useCallback(async (kind: AssetKind) => {
    try {
      const res = await fetch(`/api/assets?kind=${kind}`);
      const body = (await res.json()) as { ok: boolean; assets?: StoredAsset[] };
      if (!body.ok || !body.assets) return;
      if (kind === "audio") setAudioAssets(body.assets);
      else setImageAssets(body.assets);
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
      if (body.asset.kind === "audio") void refreshAssets("audio");
      if (body.asset.kind === "image") void refreshAssets("image");
      return body.asset.url;
    },
    [refreshAssets]
  );

  /** Number keys 1-9 fire controls in declaration order. Image controls are skipped; audio controls fire only once a clip is assigned. */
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

  /**
   * Each library is fetched only when this goof actually has a control that needs it. A
   * soundboard has no business paying for an image list, and most goofs have neither.
   */
  const hasAudioControl = controls.some((c) => c.kind === "audio");
  const hasImageControl = controls.some((c) => c.kind === "image");
  useEffect(() => {
    if (hasAudioControl) void refreshAssets("audio");
  }, [hasAudioControl, refreshAssets]);
  useEffect(() => {
    if (hasImageControl) void refreshAssets("image");
  }, [hasImageControl, refreshAssets]);

  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawer(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);

  const liveSnapshot: InstanceSnapshot = {
    ...snapshot,
    running,
    panelMode,
    chatMode,
    usage,
    rehearsal,
    instance: { ...snapshot.instance, controlValues: values },
    state: { ...snapshot.state, data: goofState, controls, pool, version },
  };

  // A take resets the instance and replays from scratch, so the feed and the last run's ticks
  // are cleared as it starts.
  const playTake = (index: number, mode: "auto" | "step") => {
    const take = rehearsal.takes.find((t) => t.index === index);
    setTakeEvents([]);
    setMessages([]);
    setActiveTake({ index, name: take?.name ?? `Take ${index}`, mode });
    void platform({ type: "playTake", index, mode });
  };

  const closeTake = () => {
    if (rehearsal.playing) void platform({ type: "stopTake" });
    setActiveTake(null);
    setTakeEvents([]);
  };

  // The widest thing on the page in both modes, and identical in both — only its neighbour
  // changes (a preview glance in Live, nothing in Test where the preview is up in the stage).
  const controlsCard = (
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
            imageAssets={imageAssets}
          />
          {/* `dispatch` explains what a press does, so it anchors to the line about pressing —
              not to the container the deck's own pin already sits in. */}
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
  );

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

          <G id="chatmode" as="span" className="tally-chatswitch">
            <span className="seg seg-sm">
              <button
                className={panelMode === "live" ? "seg-on" : ""}
                disabled={switchingMode}
                onClick={() => void switchMode({ type: "setPanelMode", mode: "live" })}
              >
                Live
              </button>
              <button
                className={panelMode === "test" ? "seg-on" : ""}
                disabled={switchingMode}
                onClick={() => void switchMode({ type: "setPanelMode", mode: "test" })}
              >
                Test
              </button>
            </span>

            {panelMode === "test" ? (
              <span className="seg seg-sm">
                <button
                  className={chatMode === "dry" ? "seg-on" : ""}
                  disabled={switchingMode}
                  onClick={() => void switchMode({ type: "setChatMode", mode: "dry" })}
                >
                  Simulated chat
                </button>
                <button
                  className={chatMode === "live" ? "seg-on seg-live" : ""}
                  disabled={switchingMode}
                  onClick={() => void switchMode({ type: "setChatMode", mode: "live" })}
                >
                  Live chat
                </button>
              </span>
            ) : null}

            {switchingMode ? (
              <span
                className="seg-spin"
                role="status"
                aria-label="Switching chat source"
              />
            ) : null}

            {chatMode === "live" ? (
              <span className="tally-chat unproven">
                {panelMode === "live" ? "live · unproven" : "real chat · unproven"}
              </span>
            ) : null}
          </G>

          <G id="spend" as="span">
            <SpendTally usage={usage} />
          </G>

          {connected ? null : (
            <span className="tally-chat unproven">reconnecting · panel may be stale</span>
          )}
        </G>

        <span className="tally-actions">
          <button className="btn-quiet" onClick={() => setDrawer("revise")}>
            Ask
          </button>
          <G id="setuptab" as="span">
            <button className="btn-quiet" onClick={() => setDrawer("setup")}>
              Setup
            </button>
          </G>
          <G id="devtab" as="span">
            <button className="btn-quiet" onClick={() => setDrawer("developer")}>
              Developer
            </button>
          </G>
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

      {panelMode === "test" ? (
        <>
          <div className="stage">
            <G id="preview" className="stage-preview">
              <OverlayPreview
                instanceId={instanceId}
                overlayToken={snapshot.instance.overlayToken}
                running={running}
                wide
                fixed
                unmuted
              />
            </G>
            <TwitchChat
              chatMode={chatMode}
              running={running}
              rehearsal={rehearsal}
              pool={pool}
              messages={messages}
              activeTake={activeTake}
              takeEvents={takeEvents}
              onInject={(userLogin, text) =>
                void platform({ type: "injectChatMessage", userLogin, text })
              }
              onPlayTake={playTake}
              onCloseTake={closeTake}
              onTakeStep={() => void platform({ type: "takeStep" })}
              onSetFiller={(on) => void platform({ type: "setFiller", on })}
            />
          </div>
          <div className="desk desk-solo">{controlsCard}</div>
        </>
      ) : (
        <div className={previewWide ? "desk desk-preview-wide" : "desk"}>
          {controlsCard}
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
          </div>
        </div>
      )}

      {drawer ? (
        <div
          className="drawer-scrim"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawer(null);
          }}
        >
          <aside
            className="drawer"
            role="dialog"
            aria-modal
            aria-label={DRAWER_LABEL[drawer]}
          >
            <header className="drawer-head">
              <h2>{DRAWER_LABEL[drawer]}</h2>
              <button
                className="drawer-close"
                onClick={() => setDrawer(null)}
                aria-label="Close"
              >
                ×
              </button>
            </header>
            <div className="drawer-body">
              {drawer === "revise" ? (
                <VersionsAndChanges
                  instanceId={instanceId}
                  onChanged={() => void resync()}
                />
              ) : drawer === "setup" ? (
                <SetupPane
                  snapshot={liveSnapshot}
                  overlayUrl={overlayUrl}
                  controls={controls}
                  values={values}
                  running={running}
                  onPlatform={(action) => void platform(action)}
                  onDispatch={(id, v) => void dispatchControl(id, v)}
                  onUpload={upload}
                />
              ) : (
                <DevPane snapshot={liveSnapshot} goofState={goofState} logs={logs} />
              )}
            </div>
          </aside>
        </div>
      ) : null}

      <GuideDock />
    </GuideProvider>
  );
}
