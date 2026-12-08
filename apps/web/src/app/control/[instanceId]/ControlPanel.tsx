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
import type { AssetKind, StoredAsset } from "@/lib/asset-types";
import { ConfirmDialog } from "@/app/_components/ConfirmDialog";
import { Drawer } from "@/app/_components/Drawer";
import { deckActions } from "./ActionDeck";
import { ControlHeader } from "./ControlHeader";
import { DevPane, type LogLine } from "./DevPane";
import { LiveStep } from "./LiveStep";
import { ReadyStep } from "./ReadyStep";
import { RehearseStep } from "./RehearseStep";
import { defaultStep, parseStep, StepNav, type Step } from "./StepNav";
import { VersionsAndChanges } from "./VersionsAndChanges";
import type { ActiveTake, TakeEvent } from "./RehearseChat";
import { expectsListener } from "./controlListeners";

const DRAWER_LABEL = {
  revise: "Ask for a change",
  developer: "Developer",
} as const;

export function ControlPanel({
  snapshot,
  overlayUrl,
  wsUrl,
  initialStep,
}: {
  snapshot: InstanceSnapshot;
  overlayUrl: string;
  wsUrl: string;
  /** Raw `?step=` from the URL: a refresh lands on the step it left. */
  initialStep?: string;
}) {
  const instanceId = snapshot.instance.id;

  // The snapshot as the runtime last reported it. The prop is the server's first paint; resyncs
  // replace this, so a saved voice binding or a spend count shows up without a page reload.
  const [liveSnapshot, setLiveSnapshot] = useState(snapshot);
  const [controls, setControls] = useState<ControlDescriptor[]>(snapshot.state.controls);
  const [values, setValues] = useState<Record<string, ControlValue>>(
    snapshot.instance.controlValues
  );
  const [running, setRunning] = useState(snapshot.running);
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
  // Switching chat source can wait on Twitch confirming a subscription; the flag is delayed to
  // mark only the slow path.
  const [switchingMode, setSwitchingMode] = useState(false);
  const [goofState, setGoofState] = useState<unknown>(snapshot.state.data);
  const [pool, setPool] = useState(snapshot.state.pool);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  // The banner has its own life: it stays until dismissed or aged out, so a new press does not
  // wipe the reason the last one failed.
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), 8000);
    return () => clearTimeout(timer);
  }, [error]);
  const [drawer, setDrawer] = useState<null | "revise" | "developer">(null);
  const [confirmReset, setConfirmReset] = useState(false);
  // Moving a running live goof into rehearsal really does cut it off from the channel, so that
  // direction asks first. The other direction is the point of going live and does not.
  const [pendingStep, setPendingStep] = useState<Step | null>(null);
  // The take waiting on a confirmation: playing one clears the goof's state, so it asks first.
  const [pendingTake, setPendingTake] = useState<{
    index: number;
    mode: "auto" | "step";
    name: string;
  } | null>(null);
  // Fetched only when the goof actually has a control that needs it, to back its picker.
  const [audioAssets, setAudioAssets] = useState<StoredAsset[]>([]);
  const [imageAssets, setImageAssets] = useState<StoredAsset[]>([]);
  // A dead socket still lets presses reach the server: the goof changes while the panel shows a
  // stale board, so keep the connection state visible.
  const [connected, setConnected] = useState(false);
  const [version, setVersion] = useState(snapshot.state.version);
  const versionRef = useRef(snapshot.state.version);
  // Usage is not socket-pushed; it rides the snapshot and refreshes on the resync after each press.
  const [usage, setUsage] = useState(snapshot.usage);
  // A version switch can move to a bundle with or without a view, so this tracks the snapshot.
  const [hasView, setHasView] = useState(snapshot.hasView);

  const [step, setStep] = useState<Step>(
    () => parseStep(initialStep) ?? defaultStep(snapshot.running, snapshot.panelMode)
  );

  const resync = useCallback(async () => {
    const res = await fetch(`/api/instances/${instanceId}/snapshot`, { cache: "no-store" });
    if (!res.ok) return;
    const body = (await res.json()) as { snapshot: InstanceSnapshot };
    applySnapshot(body.snapshot);
  }, [instanceId]);

  function applySnapshot(next: InstanceSnapshot) {
    setLiveSnapshot(next);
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
    setHasView(next.hasView);
    versionRef.current = next.state.version;
  }

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;

    const connect = () => {
      if (disposed) return;
      // The token is in the path: the runtime refuses a socket that cannot show it.
      socket = new WebSocket(`${wsUrl}/goof/${instanceId}/${snapshot.instance.overlayToken}`);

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
            // A goof may re-declare at any time: the panel is a view of the current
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
  }, [instanceId, wsUrl, resync, snapshot.instance.overlayToken]);

  const dispatchControl = useCallback(
    async (controlId: string, value: ControlValue) => {
      // Optimistic, so typing into a valued control doesn't wait on a round trip to show.
      setValues((prev) => ({ ...prev, [controlId]: value }));

      try {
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
      } catch {
        setError("Could not reach the runtime.");
      }
      void resync();
    },
    [instanceId, resync, controls]
  );

  const platform = useCallback(
    async (action: PlatformAction) => {
      try {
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
      } catch {
        setError("Could not reach the runtime.");
      }
    },
    [instanceId]
  );

  const switchMode = useCallback(
    async (action: PlatformAction) => {
      // Held back ~250ms: a fast toggle resolves first and the spinner never appears, so an
      // already-established connection switches instantly.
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
      // A held key would fire the control again and again; an open dialog owns the keyboard.
      if (e.repeat) return;
      if (drawer || document.querySelector("dialog[open]")) return;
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
  }, [controls, running, dispatchControl, values, drawer]);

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

  const goToStep = useCallback((next: Step) => {
    setStep(next);
    window.scrollTo({ top: 0 });
  }, []);

  const applyStep = (next: Step) => {
    goToStep(next);
    if (next === "rehearse" && panelMode !== "test") {
      void switchMode({ type: "setPanelMode", mode: "test" });
    }
    if (next === "live" && panelMode !== "live") {
      void switchMode({ type: "setPanelMode", mode: "live" });
    }
  };

  const selectStep = (next: Step) => {
    if (next === "rehearse" && running && panelMode === "live") {
      setPendingStep(next);
      return;
    }
    applyStep(next);
  };

  const start = () => void platform({ type: "start" });
  const stop = () => void platform({ type: "stop" });

  // Going live ends any take in flight: a take resets state, and it must not do that under a
  // live show.
  const goLive = () => {
    if (rehearsal.playing) void platform({ type: "stopTake" });
    if (activeTake) {
      setActiveTake(null);
      setTakeEvents([]);
    }
    selectStep("live");
    if (!running) start();
  };

  const startRehearsal = () => {
    if (running) {
      goLive();
      return;
    }
    start();
  };

  // The step is the URL's, so a refresh lands where the streamer left off.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("step") === step) return;
    url.searchParams.set("step", step);
    window.history.replaceState(null, "", url);
  }, [step]);

  // A goof that starts while the streamer is still on Ready is no longer setting up: move on.
  // A take starting it in Rehearse deliberately does not jump to Live.
  const wasRunning = useRef(running);
  useEffect(() => {
    if (!wasRunning.current && running && step === "ready") {
      goToStep(panelMode === "live" ? "live" : "rehearse");
    }
    wasRunning.current = running;
  }, [running, step, panelMode, goToStep]);

  // A deep link to Rehearse/Live has to agree with the panel mode the runtime is in. Once only:
  // a failed switch must not retry forever.
  const aligned = useRef(false);
  useEffect(() => {
    if (aligned.current) return;
    aligned.current = true;
    if (step === "rehearse" && panelMode !== "test") {
      if (running && panelMode === "live") setPendingStep("rehearse");
      else void switchMode({ type: "setPanelMode", mode: "test" });
    }
    if (step === "live" && panelMode !== "live") {
      void switchMode({ type: "setPanelMode", mode: "live" });
    }
  }, [step, panelMode, running, switchMode]);

  // A take resets the instance and replays from scratch, so the feed and the last run's ticks
  // are cleared as it starts.
  const playTake = (index: number, mode: "auto" | "step") => {
    const take = rehearsal.takes.find((t) => t.index === index);
    setPendingTake({ index, mode, name: take?.name ?? `Take ${index}` });
  };

  const startTake = (pending: { index: number; mode: "auto" | "step"; name: string }) => {
    setTakeEvents([]);
    setMessages([]);
    setActiveTake({ index: pending.index, name: pending.name, mode: pending.mode });
    void platform({ type: "playTake", index: pending.index, mode: pending.mode });
  };

  const closeTake = () => {
    if (rehearsal.playing) void platform({ type: "stopTake" });
    setActiveTake(null);
    setTakeEvents([]);
  };

  return (
    <div className="studio">
      <ControlHeader
        name={snapshot.definition.name}
        version={snapshot.instance.pinnedVersion}
        running={running}
        usage={usage}
        connected={connected}
        onAsk={() => setDrawer("revise")}
        onDeveloper={() => setDrawer("developer")}
        onReset={() => setConfirmReset(true)}
      />

      {error ? (
        <div className="error error-banner" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="error-banner-dismiss"
            aria-label="Dismiss"
            onClick={() => setError(null)}
          >
            ×
          </button>
        </div>
      ) : null}

      <StepNav step={step} running={running} onSelect={selectStep} />

      {step === "ready" ? (
        <ReadyStep
          snapshot={liveSnapshot}
          overlayUrl={overlayUrl}
          controls={controls}
          values={values}
          running={running}
          connected={connected}
          chatMode={chatMode}
          hasView={hasView}
          onRehearse={() => selectStep("rehearse")}
          onDispatch={(id, value) => void dispatchControl(id, value)}
          onUpload={upload}
          onSaveVoices={(bindings) => void platform({ type: "setVoiceBindings", bindings })}
        />
      ) : step === "rehearse" ? (
        <RehearseStep
          instanceId={instanceId}
          overlayToken={snapshot.instance.overlayToken}
          running={running}
          hasView={hasView}
          chatMode={chatMode}
          switchingMode={switchingMode}
          rehearsal={rehearsal}
          pool={pool}
          messages={messages}
          activeTake={activeTake}
          takeEvents={takeEvents}
          controls={controls}
          values={values}
          audioAssets={audioAssets}
          imageAssets={imageAssets}
          onSwitchChatMode={(mode) => void switchMode({ type: "setChatMode", mode })}
          onInject={(userLogin, text) =>
            void platform({ type: "injectChatMessage", userLogin, text })
          }
          onPlayTake={playTake}
          onCloseTake={closeTake}
          onTakeStep={() => void platform({ type: "takeStep" })}
          onSetFiller={(on) => void platform({ type: "setFiller", on })}
          onDispatch={(id, value) => void dispatchControl(id, value)}
          onUpload={upload}
          onGoLive={goLive}
          onStart={startRehearsal}
        />
      ) : (
        <LiveStep
          instanceId={instanceId}
          overlayToken={snapshot.instance.overlayToken}
          running={running}
          hasView={hasView}
          controls={controls}
          values={values}
          audioAssets={audioAssets}
          imageAssets={imageAssets}
          messages={messages}
          pool={pool}
          onDispatch={(id, value) => void dispatchControl(id, value)}
          onUpload={upload}
          onStart={start}
          onStop={stop}
        />
      )}

      <Drawer
        open={drawer !== null}
        title={drawer ? DRAWER_LABEL[drawer] : ""}
        onClose={() => setDrawer(null)}
      >
        {drawer === "revise" ? (
          <VersionsAndChanges instanceId={instanceId} onChanged={() => void resync()} />
        ) : drawer === "developer" ? (
          <DevPane version={version} goofState={goofState} logs={logs} />
        ) : null}
      </Drawer>

      <ConfirmDialog
        open={pendingTake !== null}
        title={`Play “${pendingTake?.name ?? "this take"}”?`}
        confirmLabel="Play it"
        onCancel={() => setPendingTake(null)}
        onConfirm={() => {
          if (pendingTake) startTake(pendingTake);
          setPendingTake(null);
        }}
      >
        <p>
          A take starts {snapshot.definition.name} over from scratch, so anything it has
          accumulated since the last run is cleared.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={pendingStep !== null}
        title="Switch to rehearsal?"
        confirmLabel="Switch to rehearsal"
        onCancel={() => setPendingStep(null)}
        onConfirm={() => {
          const next = pendingStep;
          setPendingStep(null);
          if (next) applyStep(next);
        }}
      >
        <p>
          The goof is running live. Rehearsal switches it to the simulated chat cast, so it stops
          reading your real channel until you go live again. The goof keeps running.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmReset}
        title={`Reset ${snapshot.definition.name}'s state?`}
        confirmLabel="Reset state"
        onCancel={() => setConfirmReset(false)}
        onConfirm={() => {
          setConfirmReset(false);
          void platform({ type: "resetState" });
        }}
      >
        <p>
          Everything {snapshot.definition.name} has accumulated is cleared. Its settings,
          voices and version are kept.
        </p>
        <p>This is the way back when it gets stuck mid-show, so it works while it is running.</p>
      </ConfirmDialog>
    </div>
  );
}
