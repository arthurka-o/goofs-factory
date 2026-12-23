import { AudioBridge, type AudioEvent, type AudioVoiceState } from "./audio.js";
import { generateNonce, parseBootConfig, readBootConfig, type OverlayBootConfig } from "./config.js";
import {
  SHELL_CONFIG_ELEMENT_ID,
  SHELL_PIXI_ELEMENT_ID,
  SHELL_SCENE_CANVAS_ID,
  SHELL_VIEW_ROOT_ID,
} from "./csp.js";
import {
  parseHostToView,
  sceneSpecId,
  type AssetDataMessage,
  type HostToView,
  type JsonValue,
  type QualityTier,
  type SceneBackendKind,
  type SceneSummary,
  type ViewToHost,
} from "./protocol.js";
import { SceneRenderer, type SceneEvent } from "./scene.js";
import { mountSandboxedView, type SandboxHandle, type SandboxStatus } from "./sandbox.js";
import { OverlaySocket, type HostEvent } from "./ws.js";

export interface HealthEvent {
  readonly at: number;
  readonly kind: string;
  readonly message: string;
}

export interface OverlayShellApi {
  readonly instanceId: string;
  readonly phase: string;
  getHealth(): HealthEvent[];
  getSummaries(): SceneSummary[];
  getSummary(sceneId: string): SceneSummary | null;
  getBackend(): SceneBackendKind | null;
  getAudioCalls(): { cue: string; at: number }[];
  getAudioEvents(): AudioEvent[];
  getAudioState(): { voiceCount: number; voices: AudioVoiceState[] };
  getRev(): number;
  isReady(): boolean;
  setState(state: JsonValue, rev?: number): void;
  setControls(controls: Record<string, JsonValue>, rev?: number): void;
  setQuality(tier: QualityTier | "auto"): void;
  dispose(): void;
}

export interface ShellOptions {
  readonly scope?: Window;
  readonly config?: OverlayBootConfig;
  readonly container?: HTMLElement;
}

const SUMMARY_INTERVAL_MS = 250;
const MAX_HEALTH_EVENTS = 50;

/** Owns the privileged canvas, sandboxed view, audio and socket; validates every message. */
export async function bootShell(options: ShellOptions = {}): Promise<OverlayShellApi> {
  const scope = options.scope ?? window;
  const documentRef = scope.document;
  const parsed = options.config
    ? { ok: true as const, value: options.config }
    : readBootConfig(scope, documentRef);
  if (!parsed.ok) throw new Error("the overlay boot config is invalid: " + parsed.error);
  const config = parsed.value;
  const nonce = config.nonce || generateNonce();

  const health: HealthEvent[] = [];
  const record = (kind: string, message: string): void => {
    health.push({ at: Date.now(), kind, message });
    if (health.length > MAX_HEALTH_EVENTS) health.shift();
  };

  let socket: OverlaySocket | null = null;
  const canvas = ensureCanvas(documentRef);
  const container = options.container ?? ensureContainer(documentRef);
  const renderer = new SceneRenderer({
    canvas,
    baseUrl: scriptBase(scope),
    pixiBackendUrl: readPixiBackendUrl(documentRef),
    preferredBackend: config.backend ?? "auto",
    initialTier: config.quality ?? "auto",
    onEvent: (event: SceneEvent) => onSceneEvent(event),
    onResync: (sceneId: string) => {
      socket?.send({ type: "scene.resync.request", sceneId });
      record("scene", "the scene " + sceneId + " asked for a resync");
    },
  });
  // Pixi's system ticker runs even when its application ticker is stopped.
  let started = !!config.sceneSpec;
  if (started) await renderer.init();

  let rev = 0;
  let state: JsonValue = config.initialState;
  let controls: Record<string, JsonValue> = { ...config.controls };
  let phase = "booting";
  let ready = false;
  let disposed = false;
  let frame: number | null = null;
  const scheduleScene = (): void => {
    if (disposed || frame !== null || documentRef.visibilityState === "hidden" || !renderer.hasScenes) return;
    if (!started) {
      started = true;
      void renderer.init().then(() => {
        if (disposed) renderer.dispose();
        else scheduleScene();
      }).catch(error => record("scene", describe(error)));
      return;
    }
    if (renderer.backend) frame = scope.requestAnimationFrame(tick);
  };
  const tick = (now: number): void => {
    frame = null;
    if (disposed) return;
    renderer.render(now);
    scheduleScene();
  };
  const summarySent = new Map<string, number>();

  const audioEvents: AudioEvent[] = [];
  const audio = new AudioBridge({
    enabled: config.audioEnabled,
    cues: config.audioCues ?? [],
    fetchCue: async (cue: string) => {
      const asset = config.assets?.[cue];
      if (!asset?.url) return null;
      try {
        const response = await fetch(asset.url, { credentials: "same-origin", cache: "no-store" });
        if (!response.ok) return null;
        return await response.arrayBuffer();
      } catch {
        return null;
      }
    },
    onEvent: (event) => {
      audioEvents.push(event);
      if (audioEvents.length > 50) audioEvents.shift();
      socket?.send({ type: "audio.event", event });
    },
  });

  const post = (message: HostToView): void => {
    if (disposed) return;
    const validated = parseHostToView(message);
    if (!validated.ok) {
      record("shell", "the shell built an invalid message: " + validated.error);
      return;
    }
    sandbox?.post(validated.value);
  };

  const publishState = (next: JsonValue, nextRev: number, nextControls?: Record<string, JsonValue>): void => {
    state = next;
    rev = nextRev;
    if (nextControls) controls = nextControls;
    post({
      tag: "state",
      rev,
      state,
      controls,
      theme: config.theme,
    });
  };

  const publishControls = (next: Record<string, JsonValue>, nextRev: number): void => {
    controls = next;
    rev = nextRev;
    post({ tag: "controls", rev, controls });
  };

  const sendSummary = (sceneId: string, force = false): void => {
    const now = Date.now();
    const last = summarySent.get(sceneId) ?? 0;
    if (!force && now - last < SUMMARY_INTERVAL_MS) return;
    summarySent.set(sceneId, now);
    const summary = renderer.summary(sceneId);
    if (!summary) return;
    post({ tag: "scene.summary", sceneId, summary });
  };

  const handleViewMessage = (message: ViewToHost): void => {
    switch (message.tag) {
      case "error": {
        record("view", message.phase + ": " + message.message);
        socket?.send({
          type: "view.error",
          phase: message.phase,
          message: message.message,
          stack: message.stack ?? null,
        });
        return;
      }
      case "audio": {
        void handleAudio(message);
        return;
      }
      case "scene.mount": {
        renderer.setMount(message.sceneId, message.rect, message.z, message.fit, message.visible);
        scheduleScene();
        return;
      }
      case "scene.spec": {
        renderer.upsertScene(message.sceneId, message.generation, message.spec);
        scheduleScene();
        return;
      }
      case "scene.batch": {
        const result = renderer.applyBatch(message.sceneId, message.generation, message.seq, message.bytes);
        if (!result.ok) {
          record("scene", "a batch frame was rejected: " + (result.error ?? "unknown reason"));
          return;
        }
        sendSummary(message.sceneId);
        return;
      }
      case "scene.summary": {
        record("scene", "the view reported a summary for " + message.sceneId);
        return;
      }
      case "asset.request": {
        void handleAssetRequest(message.requestId, message.assetId);
        return;
      }
      case "ready": {
        record("view", "the view reported ready");
        return;
      }
    }
  };

  const handleAudio = async (message: Extract<ViewToHost, { tag: "audio" }>): Promise<void> => {
    let result;
    if (message.op === "play") {
      result = await audio.play(message.cue, {
        volume: message.volume,
        loop: message.loop,
        fadeMs: message.fadeMs,
      });
    } else if (message.op === "stop") {
      result = audio.stop(message.cue);
    } else {
      result = audio.setVolume(message.cue, message.volume ?? 1);
    }
    post({
      tag: "audio",
      op: message.op,
      requestId: message.requestId,
      cue: message.cue,
      result,
    });
  };

  const handleAssetRequest = async (requestId: number, assetId: string): Promise<void> => {
    const asset = config.assets?.[assetId];
    if (!asset?.url) {
      record("asset", "the view asked for the unknown asset " + assetId);
      post({ tag: "asset.data", requestId, assetId, error: "not_found" });
      return;
    }
    try {
      const response = await fetch(asset.url, { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) throw new Error("status " + response.status);
      const bytes = await response.arrayBuffer();
      const message: AssetDataMessage = {
        tag: "asset.data",
        requestId,
        assetId,
        mime: asset.mime,
        bytes,
      };
      post(message);
    } catch (error) {
      record("asset", "the asset " + assetId + " could not be delivered: " + describe(error));
      post({ tag: "asset.data", requestId, assetId, error: "unavailable" });
    }
  };

  function onSceneEvent(event: SceneEvent): void {
    switch (event.type) {
      case "backend":
        record("scene", "the scene backend is " + event.backend);
        socket?.send({ type: "scene.backend", backend: event.backend });
        return;
      case "context-lost":
        record("scene", "the scene context was lost");
        socket?.send({ type: "scene.context", state: "lost", sceneIds: event.sceneIds });
        return;
      case "recovered":
        scheduleScene();
        record("scene", "the scene context was restored on " + event.backend);
        socket?.send({ type: "scene.context", state: "recovered", backend: event.backend });
        return;
      case "tier":
        record("scene", "the quality tier changed to " + event.tier);
        socket?.send({ type: "scene.quality", tier: event.tier });
        return;
      case "status":
        socket?.send({ type: "scene.status", sceneId: event.sceneId, status: event.status });
        return;
      case "error":
        record("scene", event.message);
        return;
    }
  }

  const handleHostAudio = async (event: Extract<HostEvent, { type: "audio" }>): Promise<void> => {
    let result;
    if (event.op === "play") {
      const options = {
        volume: event.volume,
        loop: event.loop,
        fadeMs: event.fadeMs,
        mime: event.mime,
      };
      result = event.bytes
        ? await audio.playClip(event.cue, event.bytes, options)
        : await audio.play(event.cue, options);
    } else if (event.op === "stop") {
      result = audio.stop(event.cue);
    } else {
      result = audio.setVolume(event.cue, event.volume ?? 1);
    }
    if (!result.ok) {
      record("audio", "the host audio " + event.cue + " was refused: " + (result.code ?? "unknown"));
    }
  };

  const handleHostEvent = (event: HostEvent): void => {
    switch (event.type) {
      case "state": {
        publishState(event.state, event.rev, event.controls);
        return;
      }
      case "controls": {
        publishControls(event.controls, event.rev);
        return;
      }
      case "theme": {
        post({ tag: "state", rev, state, controls, theme: event.theme });
        return;
      }
      case "resize": {
        renderer.setViewport(event.width, event.height, event.dpr);
        post({ tag: "resize", width: event.width, height: event.height, dpr: event.dpr });
        return;
      }
      case "scene.spec": {
        renderer.upsertScene(event.sceneId, event.generation, event.spec);
        scheduleScene();
        post({ tag: "scene.spec", sceneId: event.sceneId, generation: event.generation, spec: event.spec });
        return;
      }
      case "scene.batch": {
        const result = renderer.applyBatch(event.sceneId, event.generation, event.seq, event.bytes);
        if (!result.ok) {
          record("scene", "a host batch frame was rejected: " + (result.error ?? "unknown reason"));
          return;
        }
        sendSummary(event.sceneId);
        return;
      }
      case "scene.command": {
        renderer.emit(event.sceneId, event.command);
        return;
      }
      case "audio": {
        void handleHostAudio(event);
        return;
      }
      case "error": {
        record("host", event.message);
        return;
      }
      case "pong":
        return;
    }
  };

  let sandbox: SandboxHandle | null = null;
  const onSandboxStatus = (status: SandboxStatus, detail?: string): void => {
    if (status === "ready") {
      phase = "ready";
      ready = true;
      socket?.send({ type: "overlay.ready", instanceId: config.instanceId });
      return;
    }
    if (status === "failed") {
      phase = "failed";
      record("view", detail ?? "the view failed to mount");
      socket?.send({ type: "overlay.failed", instanceId: config.instanceId, detail: detail ?? null });
      return;
    }
    if (status === "disposed") phase = "disposed";
  };

  try {
    sandbox = await mountSandboxedView({
      container,
      viewScriptUrl: config.viewScriptUrl,
      viewKey: config.instanceId,
      nonce,
      theme: config.theme,
      viewport: { width: scope.innerWidth, height: scope.innerHeight, dpr: scope.devicePixelRatio || 1 },
      onMessage: handleViewMessage,
      onStatus: onSandboxStatus,
    });
  } catch (error) {
    phase = "failed";
    record("view", "the view could not be mounted: " + describe(error));
  }

  if (sandbox) {
    sandbox.ready
      .then(() => {
        publishState(state, rev, controls);
        publishControls(controls, rev);
      })
      .catch(() => undefined);
  }

  if (config.sceneSpec) {
    renderer.upsertScene(sceneSpecId(config.sceneSpec), 1, config.sceneSpec);
  }

  const viewport = () => ({
    width: scope.innerWidth,
    height: scope.innerHeight,
    dpr: Math.min(Math.max(scope.devicePixelRatio || 1, 1), 3),
  });
  const initial = viewport();
  renderer.setViewport(initial.width, initial.height, initial.dpr);

  if (config.wsUrl) {
    socket = new OverlaySocket({
      url: config.wsUrl,
      instanceId: config.instanceId,
      onEvent: handleHostEvent,
      onError: (message) => record("socket", message),
    });
    socket.connect();
  }

  scheduleScene();

  const onVisibility = (): void => {
    if (disposed) return;
    if (documentRef.visibilityState === "hidden") {
      if (frame !== null) scope.cancelAnimationFrame(frame);
      frame = null;
      return;
    }
    scheduleScene();
  };
  documentRef.addEventListener("visibilitychange", onVisibility);

  const api: OverlayShellApi = {
    get instanceId() {
      return config.instanceId;
    },
    get phase() {
      return phase;
    },
    getHealth: () => health.slice(),
    getSummaries: () => renderer.summaries(),
    getSummary: (sceneId: string) => renderer.summary(sceneId),
    getBackend: () => renderer.backend,
    getAudioCalls: () => audio.calls.slice(),
    getAudioEvents: () => audioEvents.slice(),
    getAudioState: () => ({
      voiceCount: audio.voiceCount,
      voices: audio.voiceStates(),
    }),
    getRev: () => rev,
    isReady: () => ready,
    setState: (next: JsonValue, nextRev?: number) => publishState(next, nextRev ?? rev + 1),
    setControls: (next: Record<string, JsonValue>, nextRev?: number) =>
      publishControls(next, nextRev ?? rev + 1),
    setQuality: (tier: QualityTier | "auto") => renderer.setQuality(tier),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (frame !== null) scope.cancelAnimationFrame(frame);
      documentRef.removeEventListener("visibilitychange", onVisibility);
      sandbox?.dispose();
      socket?.close();
      audio.dispose();
      renderer.dispose();
      phase = "disposed";
    },
  };

  return api;
}

function ensureCanvas(documentRef: Document): HTMLCanvasElement {
  const existing = documentRef.getElementById(SHELL_SCENE_CANVAS_ID);
  if (existing instanceof HTMLCanvasElement) return existing;
  const canvas = documentRef.createElement("canvas");
  canvas.id = SHELL_SCENE_CANVAS_ID;
  canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;pointer-events:none";
  documentRef.body.appendChild(canvas);
  return canvas;
}

function ensureContainer(documentRef: Document): HTMLElement {
  const existing = documentRef.getElementById(SHELL_VIEW_ROOT_ID);
  if (existing) return existing;
  const container = documentRef.createElement("div");
  container.id = SHELL_VIEW_ROOT_ID;
  container.style.cssText = "position:fixed;inset:0;width:100%;height:100%";
  documentRef.body.appendChild(container);
  return container;
}

function scriptBase(scope: Window): string {
  const current = scope.document?.currentScript as HTMLScriptElement | null;
  if (current?.src) return new URL(".", current.src).href;
  return scope.document?.baseURI ?? scope.location?.href ?? ".";
}

function readPixiBackendUrl(documentRef: Document): string | undefined {
  const element = documentRef.getElementById(SHELL_PIXI_ELEMENT_ID);
  const text = element?.textContent?.trim();
  if (!text) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "string" || value.length === 0) return undefined;
    return new URL(value, documentRef.baseURI).href;
  } catch {
    return undefined;
  }
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export { SHELL_CONFIG_ELEMENT_ID, SHELL_PIXI_ELEMENT_ID };
