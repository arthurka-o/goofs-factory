import type { JsonValue } from "@goofs/goof-sdk/json";
import type { OverlayTokens, TokenPack } from "@goofs/goof-sdk/tokens";
import type { HostToViewMessage, ViewToHostMessage } from "@goofs/goof-sdk/view";
import { defaultTokens, resolveTokens } from "./tokens.js";

export interface Viewport {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

export interface OverlaySnapshot {
  readonly state: JsonValue;
  readonly hasState: boolean;
  readonly controls: Readonly<Record<string, JsonValue>>;
  readonly viewport: Viewport;
  readonly theme: OverlayTokens | undefined;
  readonly rev: number;
}

export type BridgeListener = () => void;

export interface Bridge {
  readonly mode: "host" | "standalone";
  readonly capabilities: readonly string[];
  getSnapshot(): OverlaySnapshot;
  setState(state: JsonValue, controls?: Readonly<Record<string, JsonValue>>): void;
  subscribe(listener: BridgeListener): () => void;
  onMessage(handler: (message: HostToViewMessage) => void): () => void;
  send(message: ViewToHostMessage): void;
  request(message: ViewToHostMessage, timeoutMs: number): Promise<HostToViewMessage | null>;
  dispose(): void;
}

const DEFAULT_VIEWPORT: Viewport = { width: 1920, height: 1080, dpr: 1 };

function emptySnapshot(): OverlaySnapshot {
  return {
    state: null,
    hasState: false,
    controls: {},
    viewport: DEFAULT_VIEWPORT,
    theme: undefined,
    rev: 0,
  };
}

function normalizeTheme(theme: unknown): OverlayTokens | undefined {
  if (!theme || typeof theme !== "object" || Array.isArray(theme)) return undefined;
  try {
    return resolveTokens(theme as TokenPack, defaultTokens);
  } catch {
    return undefined;
  }
}

interface PendingRequest {
  readonly resolve: (message: HostToViewMessage | null) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

class HostBridge implements Bridge {
  readonly mode = "host" as const;
  private port: MessagePort | null = null;
  private listeners = new Set<BridgeListener>();
  private messageHandlers = new Set<(message: HostToViewMessage) => void>();
  private pending = new Map<number, PendingRequest>();
  private snapshot: OverlaySnapshot = emptySnapshot();
  private capabilityList: readonly string[] = [];
  private disposed = false;

  get capabilities(): readonly string[] {
    return this.capabilityList;
  }

  getSnapshot(): OverlaySnapshot {
    return this.snapshot;
  }

  setState(state: JsonValue, controls?: Readonly<Record<string, JsonValue>>): void {
    this.snapshot = {
      ...this.snapshot,
      state,
      hasState: true,
      controls: controls ?? this.snapshot.controls,
      rev: this.snapshot.rev + 1,
    };
    this.emit();
  }

  subscribe(listener: BridgeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onMessage(handler: (message: HostToViewMessage) => void): () => void {
    this.messageHandlers.add(handler);
    return () => {
      this.messageHandlers.delete(handler);
    };
  }

  send(message: ViewToHostMessage): void {
    this.port?.postMessage(message);
  }

  request(message: ViewToHostMessage, timeoutMs: number): Promise<HostToViewMessage | null> {
    const requestId = "requestId" in message ? message.requestId : undefined;
    if (requestId === undefined) {
      this.send(message);
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve(null);
      }, timeoutMs);
      this.pending.set(requestId, { resolve, timer });
      this.send(message);
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
    this.pending.clear();
    this.listeners.clear();
    this.messageHandlers.clear();
    this.port?.close();
    this.port = null;
  }

  adopt(port: MessagePort, capabilities: readonly string[], theme: unknown, viewport?: Viewport): void {
    this.port = port;
    this.capabilityList = capabilities;
    port.onmessage = (event: MessageEvent) => {
      this.handle(event.data as HostToViewMessage);
    };
    port.start();
    const normalized = normalizeTheme(theme);
    this.snapshot = {
      ...this.snapshot,
      theme: normalized ?? this.snapshot.theme,
      viewport: viewport ?? this.snapshot.viewport,
    };
    this.emit();
  }

  private handle(message: HostToViewMessage): void {
    if (!message || typeof message !== "object") return;
    for (const handler of this.messageHandlers) handler(message);
    const withId = message as { requestId?: number };
    if (typeof withId.requestId === "number") {
      const pending = this.pending.get(withId.requestId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(withId.requestId);
        pending.resolve(message);
      }
    }
    if (message.tag === "state") {
      this.snapshot = {
        ...this.snapshot,
        state: message.state,
        hasState: true,
        controls: message.controls ?? this.snapshot.controls,
        theme: normalizeTheme(message.theme) ?? this.snapshot.theme,
        rev: message.rev,
      };
    } else if (message.tag === "controls") {
      this.snapshot = { ...this.snapshot, controls: message.controls, rev: message.rev };
    } else if (message.tag === "resize") {
      this.snapshot = {
        ...this.snapshot,
        viewport: { width: message.width, height: message.height, dpr: message.dpr },
      };
    }
    this.emit();
  }

  private emit(): void {
    if (this.disposed) return;
    for (const listener of this.listeners) listener();
  }
}

class StandaloneBridge implements Bridge {
  readonly mode = "standalone" as const;
  readonly capabilities: readonly string[] = [];
  private listeners = new Set<BridgeListener>();
  private messageHandlers = new Set<(message: HostToViewMessage) => void>();
  private snapshot: OverlaySnapshot = emptySnapshot();

  getSnapshot(): OverlaySnapshot {
    return this.snapshot;
  }

  setState(state: JsonValue, controls?: Readonly<Record<string, JsonValue>>): void {
    this.snapshot = {
      ...this.snapshot,
      state,
      hasState: true,
      controls: controls ?? this.snapshot.controls,
      rev: this.snapshot.rev + 1,
    };
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: BridgeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onMessage(handler: (message: HostToViewMessage) => void): () => void {
    this.messageHandlers.add(handler);
    return () => {
      this.messageHandlers.delete(handler);
    };
  }

  send(message: ViewToHostMessage): void {
    const requestId = "requestId" in message ? message.requestId : undefined;
    if (requestId === undefined) return;
    if (message.tag === "audio") {
      this.emit({
        tag: "audio",
        op: message.op,
        requestId,
        cue: message.cue,
        result: { ok: false, code: "unsupported" },
      });
      return;
    }
    if (message.tag === "asset.request") {
      this.emit({
        tag: "asset.data",
        requestId,
        assetId: message.assetId,
        error: "not_available",
      });
    }
  }

  request(message: ViewToHostMessage, timeoutMs: number): Promise<HostToViewMessage | null> {
    return new Promise((resolve) => {
      setTimeout(() => resolve(null), Math.min(timeoutMs, 0));
    });
  }

  dispose(): void {
    this.listeners.clear();
  }

  private emit(message: HostToViewMessage): void {
    for (const handler of this.messageHandlers) handler(message);
    for (const listener of this.listeners) listener();
  }
}

let standaloneBridge: StandaloneBridge | null = null;

export function getStandaloneBridge(): Bridge {
  if (!standaloneBridge) standaloneBridge = new StandaloneBridge();
  return standaloneBridge;
}

export interface BootInfo {
  readonly protocol: number;
  readonly viewKey?: string;
  readonly nonce?: string;
}

export function readBootInfo(): BootInfo | null {
  const boot = (globalThis as { __GOOF_BOOT__?: BootInfo }).__GOOF_BOOT__;
  if (!boot || typeof boot !== "object") return null;
  return boot;
}

/** Waits for the host handshake. The nonce is the only identity in an opaque origin. */
export function connectHostBridge(timeoutMs: number): Promise<Bridge> {
  const boot = readBootInfo();
  if (!boot || !boot.nonce) return Promise.reject(new Error("missing boot nonce"));
  return new Promise<Bridge>((resolve, reject) => {
    const bridge = new HostBridge();
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      window.removeEventListener("message", onMessage);
      reject(new Error("host handshake timed out"));
    }, timeoutMs);
    const onMessage = (event: MessageEvent): void => {
      if (settled) return;
      if (event.source !== window.parent) return;
      const data = event.data as { tag?: string; protocol?: number; nonce?: string } | undefined;
      if (!data || data.tag !== "hello" || data.protocol !== 1) return;
      if (data.nonce !== boot.nonce) return;
      const port = event.ports[0];
      if (!port) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      const hello = event.data as {
        capabilities?: readonly string[];
        theme?: OverlayTokens;
        viewport?: Viewport;
      };
      bridge.adopt(port, hello.capabilities ?? [], hello.theme, hello.viewport);
      resolve(bridge);
    };
    window.addEventListener("message", onMessage);
  });
}
