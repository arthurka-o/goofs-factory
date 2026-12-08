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
import { CommandPalette } from "./CommandPalette";
import { ControlHeader } from "./ControlHeader";
import { DevPane, type LogLine } from "./DevPane";
import { LiveStep } from "./LiveStep";
import { ReadyStep } from "./ReadyStep";
import { RehearseStep } from "./RehearseStep";
import { defaultStep, parseStep, StepNav, type Step } from "./StepNav";
import { VersionsAndChanges } from "./VersionsAndChanges";
import type { ActiveTake, TakeEvent } from "./RehearseChat";
import type { PaletteCommand } from "./paletteSearch";
import { expectsListener } from "./controlListeners";

const DRAWER_LABEL = {
  revise: "Ask for a change",
  developer: "Developer",
} as const;

const RECENT_KEY = "goofs:palette:recent";
const RECENTS_MAX = 6;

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
  const [notice, setNotice] = useState<string | null>(null);
  // The banner has its own life: it stays until dismissed or aged out, so a new press does not
  // wipe the reason the last one failed.
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), 8000);
    return () => clearTimeout(timer);
  }, [error]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  const [drawer, setDrawer] = useState<null | "revise" | "developer">(null);
  const [revealVersions, setRevealVersions] = useState(false);
  // Moving a running live goof into rehearsal really does cut it off from the channel, so that
  // direction asks first. The other direction is the point of going live and does not.
  const [pendingStep, setPendingStep] = useState<{ step: Step; target?: string } | null>(null);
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
  // The command palette: every action in one fuzzy search, and the ids of what ran last.
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const recentsLoaded = useRef(false);
  // Live's chat column: a stored choice wins; with none, chat follows the goof.
  const [liveChatChoice, setLiveChatChoice] = useState<boolean | null>(null);
  const liveChatOpen = liveChatChoice ?? running;
  // A section a command sent the streamer to, scrolled into view once its step has rendered.
  const [revealTarget, setRevealTarget] = useState<string | null>(null);
  // The shortcut label is the platform's: ⌘ on a Mac, Ctrl everywhere else. Resolved after mount.
  const [modLabel, setModLabel] = useState("Ctrl");

  const [step, setStep] = useState<Step>(
    () => parseStep(initialStep) ?? defaultStep(snapshot.running, snapshot.panelMode)
  );

  useEffect(() => {
    setModLabel(/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl");
  }, []);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) {
        setRecentIds(parsed.filter((entry): entry is string => typeof entry === "string"));
      }
    } catch {
      /* no recents: the palette still has every command */
    }
    recentsLoaded.current = true;
  }, []);

  useEffect(() => {
    if (!recentsLoaded.current) return;
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(recentIds));
    } catch {
      /* the list is a convenience, not state */
    }
  }, [recentIds]);

  const remember = useCallback((id: string) => {
    setRecentIds((previous) => [id, ...previous.filter((entry) => entry !== id)].slice(0, RECENTS_MAX));
  }, []);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(`goofs:live-chat:${instanceId}`);
      if (stored === "on" || stored === "off") setLiveChatChoice(stored === "on");
    } catch {
      /* no stored choice: chat follows the goof */
    }
  }, [instanceId]);

  const toggleLiveChat = useCallback(() => {
    const next = !liveChatOpen;
    setLiveChatChoice(next);
    try {
      localStorage.setItem(`goofs:live-chat:${instanceId}`, next ? "on" : "off");
    } catch {
      /* the toggle still works for this visit */
    }
  }, [instanceId, liveChatOpen]);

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

  // Cmd/Ctrl+K toggles the palette from any step; the dialog itself owns Escape and focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      if (e.repeat) return;
      // Another modal owns the keyboard: closing it is its own Escape, not a palette on top.
      if (!paletteOpen && document.querySelector("dialog[open]")) return;
      setPaletteOpen((open) => !open);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [paletteOpen]);

  // The palette closes before its command runs, so the step it asked for is already committed
  // when this scrolls it into view.
  useEffect(() => {
    if (!revealTarget) return;
    const el = document.querySelector<HTMLElement>(revealTarget);
    if (el instanceof HTMLDetailsElement) el.open = true;
    el?.scrollIntoView({ block: "start" });
    setRevealTarget(null);
  }, [revealTarget]);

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

  const selectStep = (next: Step, target?: string) => {
    if (next === "rehearse" && running && panelMode === "live") {
      setPendingStep({ step: next, target });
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
      if (running && panelMode === "live") setPendingStep({ step: "rehearse" });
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

  const copyOverlayUrl = useCallback(
    async (what: string) => {
      try {
        await navigator.clipboard.writeText(overlayUrl);
        setNotice(`${what} copied.`);
      } catch {
        setError("Could not copy the URL.");
      }
    },
    [overlayUrl]
  );

  const openOverlay = useCallback(() => {
    window.open(
      `/overlay/${instanceId}/${snapshot.instance.overlayToken}`,
      `goof-preview-${instanceId}`,
      "width=1280,height=760"
    );
  }, [instanceId, snapshot.instance.overlayToken]);

  const goTo = (next: Step, target?: string) => {
    setDrawer(null);
    selectStep(next, target);
  };

  // Every action on the page, in the order the palette lists it when the search is empty.
  const commands: PaletteCommand[] = [];
  const add = (command: PaletteCommand) => commands.push(command);

  add({
    id: "goof.toggle",
    label: running ? "Stop the goof" : "Start the goof",
    group: "Goof",
    hint: running ? "running" : "stopped",
    keywords: "begin end play pause",
    run: () => void platform({ type: running ? "stop" : "start" }),
  });
  add({
    id: "goof.reset",
    label: "Reset goof state…",
    group: "Goof",
    keywords: "clear wipe danger",
    confirm: {
      title: `Reset ${snapshot.definition.name}'s state?`,
      body: "Everything it has accumulated is cleared. Its settings, voices and version are kept, and it works while the goof is running.",
      label: "Reset state",
      tone: "danger",
    },
    run: () => void platform({ type: "resetState" }),
  });

  // The goof's own deck, searchable: a button runs, a picked audio or image action uses its pick.
  for (const control of deckActions(controls)) {
    if (control.kind === "button") {
      add({
        id: `control.${control.id}`,
        label: control.label,
        group: "Controls",
        keywords: `goof control ${control.group ?? ""}`,
        run: () => void dispatchControl(control.id, null),
      });
      continue;
    }
    if (control.kind !== "audio" && control.kind !== "image") continue;
    const value = values[control.id];
    const picked = typeof value === "string" ? value : "";
    add({
      id: `control.${control.id}`,
      label: control.label,
      group: "Controls",
      hint: picked ? undefined : `no ${control.kind}`,
      keywords: `goof control ${control.group ?? ""}`,
      disabled: picked === "",
      disabledReason:
        picked === ""
          ? `Pick ${control.kind === "audio" ? "a clip" : "an image"} on the deck first`
          : undefined,
      run: () => void dispatchControl(control.id, picked),
    });
  }

  add({
    id: "step.ready",
    label: "Go to Ready",
    group: "Steps",
    keywords: "setup prepare check",
    disabled: step === "ready",
    disabledReason: step === "ready" ? "You are here" : undefined,
    run: () => goTo("ready"),
  });
  add({
    id: "step.rehearse",
    label: "Go to Rehearse",
    group: "Steps",
    keywords: "test try stage",
    disabled: step === "rehearse",
    disabledReason: step === "rehearse" ? "You are here" : undefined,
    run: () => goTo("rehearse"),
  });
  add({
    id: "step.live",
    label: "Go to Live",
    group: "Steps",
    keywords: "stream air channel",
    disabled: step === "live",
    disabledReason: step === "live" ? "You are here" : undefined,
    run: () => goTo("live"),
  });

  if (panelMode === "test") {
    add({
      id: "chat.dry",
      label: "Use simulated chat",
      group: "Chat source",
      keywords: "dry fake test",
      disabled: chatMode === "dry" || switchingMode,
      disabledReason: chatMode === "dry" ? "Already simulated" : switchingMode ? "Switching…" : undefined,
      run: () => void switchMode({ type: "setChatMode", mode: "dry" }),
    });
    add({
      id: "chat.live",
      label: "Use live chat",
      group: "Chat source",
      keywords: "real twitch channel",
      disabled: chatMode === "live" || switchingMode,
      disabledReason: chatMode === "live" ? "Already live" : switchingMode ? "Switching…" : undefined,
      run: () => void switchMode({ type: "setChatMode", mode: "live" }),
    });

    if (chatMode === "dry") {
      for (const take of rehearsal.takes) {
        add({
          id: `take.${take.index}`,
          label: `▶ ${take.name}`,
          group: "Takes",
          hint: take.demonstrates ? `scenario ${take.demonstrates}` : undefined,
          keywords: "rehearse test run",
          confirm: {
            title: `Play “${take.name}”?`,
            body: `A take starts ${snapshot.definition.name} over from scratch, so anything it has accumulated since the last run is cleared.`,
            label: "Play it",
          },
          run: () => {
            goTo("rehearse");
            startTake({ index: take.index, mode: "auto", name: take.name });
          },
        });
      }
      add({
        id: "take.filler",
        label: rehearsal.filler ? "Turn off background chatter" : "Turn on background chatter",
        group: "Takes",
        hint: rehearsal.filler ? "on" : "off",
        keywords: "filler ambient messages",
        run: () => void platform({ type: "setFiller", on: !rehearsal.filler }),
      });
    }
    if (rehearsal.playing) {
      add({
        id: "take.stop",
        label: "Stop the running take",
        group: "Takes",
        hint: rehearsal.playing.name,
        run: () => closeTake(),
      });
      if (rehearsal.playing.mode === "step") {
        add({
          id: "take.next",
          label: "Next take step",
          group: "Takes",
          run: () => void platform({ type: "takeStep" }),
        });
      }
    }
  }

  if (panelMode === "live") {
    add({
      id: "live.chat",
      label: liveChatOpen ? "Hide chat" : "Show chat",
      group: "Live",
      hint: liveChatOpen ? "on" : "off",
      keywords: "chat feed twitch column",
      run: toggleLiveChat,
    });
  } else {
    add({
      id: "takes.open",
      label: "Open chat & takes",
      group: "Takes",
      keywords: "feed messages inject compose rehearse",
      run: () => goTo("rehearse", ".rehearse-chat"),
    });
  }

  add({
    id: "setup.overlay",
    label: "Setup: Overlay in OBS",
    group: "Setup",
    keywords: "browser source url obs",
    run: () => goTo("ready", "#ready-card-overlay"),
  });
  add({
    id: "setup.copy",
    label: "Copy OBS browser-source URL",
    group: "Setup",
    keywords: "overlay url clipboard",
    run: () => void copyOverlayUrl("OBS browser-source URL"),
  });
  add({
    id: "setup.voices",
    label: "Setup: Voices",
    group: "Setup",
    keywords: "tts bindings roles",
    run: () => goTo("ready", "#ready-card-voices"),
  });
  add({
    id: "setup.spend",
    label: "Setup: Spend",
    group: "Setup",
    keywords: "usage tokens characters cost",
    run: () => goTo("ready", "#ready-spend"),
  });
  add({
    id: "setup.settings",
    label: "Setup: Goof settings",
    group: "Setup",
    keywords: "configure fields",
    run: () => goTo("ready", "#ready-card-settings"),
  });

  add({
    id: "ask.open",
    label: "Ask for a change",
    group: "Ask & versions",
    keywords: "revise improve chat edit",
    run: () => {
      setRevealVersions(false);
      setDrawer("revise");
    },
  });
  add({
    id: "versions.open",
    label: "Open versions",
    group: "Ask & versions",
    keywords: "history rollback changelog",
    run: () => {
      setRevealVersions(true);
      setDrawer("revise");
    },
  });

  add({
    id: "dev.open",
    label: "Open developer tools",
    group: "Developer",
    keywords: "logs state console inspect",
    run: () => setDrawer("developer"),
  });

  add({
    id: "preview.window",
    label: "Open the overlay in a window",
    group: "Preview",
    keywords: "popup obs",
    disabled: !running,
    disabledReason: "Start the goof first",
    run: () => openOverlay(),
  });
  add({
    id: "preview.copy",
    label: "Copy the overlay URL",
    group: "Preview",
    keywords: "clipboard obs browser source",
    run: () => void copyOverlayUrl("Overlay URL"),
  });

  return (
    <div className="studio">
      <ControlHeader
        name={snapshot.definition.name}
        version={liveSnapshot.instance.pinnedVersion}
        running={running}
        usage={usage}
        connected={connected}
        modLabel={modLabel}
        onCommands={() => setPaletteOpen(true)}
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

      {notice ? (
        <p className="notice-banner" role="status">
          {notice}
        </p>
      ) : null}

      <StepNav step={step} running={running} panelMode={panelMode} onSelect={selectStep} />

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
          controls={controls}
          values={values}
          audioAssets={audioAssets}
          imageAssets={imageAssets}
          messages={messages}
          pool={pool}
          chatOpen={liveChatOpen}
          onToggleChat={toggleLiveChat}
          onDispatch={(id, value) => void dispatchControl(id, value)}
          onUpload={upload}
          onStart={start}
          onStop={stop}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        commands={commands}
        recentIds={recentIds}
        onRun={(command) => {
          remember(command.id);
          setPaletteOpen(false);
          command.run();
        }}
        onClose={() => setPaletteOpen(false)}
      />

      <Drawer
        open={drawer !== null}
        title={drawer ? DRAWER_LABEL[drawer] : ""}
        onClose={() => {
          setDrawer(null);
          setRevealVersions(false);
        }}
      >
        {drawer === "revise" ? (
          <VersionsAndChanges
            instanceId={instanceId}
            reveal={revealVersions ? "versions" : null}
            onChanged={() => void resync()}
          />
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
        tone="primary"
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
          if (!next) return;
          applyStep(next.step);
          if (next.target) setRevealTarget(next.target);
        }}
        tone="primary"
      >
        <p>
          The goof is running live. Rehearsal switches it to the simulated chat cast, so it stops
          reading your real channel until you go live again. The goof keeps running.
        </p>
      </ConfirmDialog>
    </div>
  );
}
