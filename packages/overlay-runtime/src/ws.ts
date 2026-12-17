import { fail, isIdentifier, isPlainObject, isUint32, ok, type Valid } from "./validate.js";
import {
  isProtocolSceneSpec,
  parseSceneCommand,
  parseSceneSpec,
  type JsonValue,
  type SceneCommand,
  type SceneSpec,
  type ThemeTokens,
} from "./protocol.js";

export type HostEvent =
  | { readonly type: "state"; readonly rev: number; readonly state: JsonValue; readonly controls?: Record<string, JsonValue>; readonly theme?: ThemeTokens }
  | { readonly type: "controls"; readonly rev: number; readonly controls: Record<string, JsonValue> }
  | { readonly type: "theme"; readonly theme: ThemeTokens }
  | { readonly type: "resize"; readonly width: number; readonly height: number; readonly dpr: number }
  | { readonly type: "scene.spec"; readonly sceneId: string; readonly generation: number; readonly spec: SceneSpec }
  | { readonly type: "scene.batch"; readonly sceneId: string; readonly generation: number; readonly seq: number; readonly bytes: ArrayBuffer }
  | { readonly type: "scene.command"; readonly sceneId: string; readonly command: SceneCommand }
  | {
      readonly type: "audio";
      readonly op: "play" | "stop" | "volume";
      readonly cue: string;
      readonly volume?: number;
      readonly loop?: boolean;
      readonly fadeMs?: number;
      readonly mime?: string;
      readonly bytes?: ArrayBuffer;
    }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "pong" };

export type SocketStatus = "idle" | "connecting" | "open" | "closed";

export interface OverlaySocketOptions {
  readonly url: string;
  readonly instanceId: string;
  readonly onEvent: (event: HostEvent) => void;
  readonly onStatus?: (status: SocketStatus) => void;
  readonly onError?: (message: string) => void;
  readonly minDelayMs?: number;
  readonly maxDelayMs?: number;
}

/** Parses one host event; unknown shapes are rejected. */
export function parseHostEvent(raw: unknown): Valid<HostEvent> {
  if (!isPlainObject(raw)) return fail("a host event must be an object");
  const type = raw["type"];
  switch (type) {
    case "state": {
      const rev = raw["rev"];
      if (!isUint32(rev)) return fail("state rev must be a uint32");
      const out: Record<string, unknown> = { type: "state", rev, state: raw["state"] ?? null };
      const controls = raw["controls"];
      if (controls !== undefined) out["controls"] = controls;
      const theme = raw["theme"];
      if (theme !== undefined) out["theme"] = theme;
      return ok(out as unknown as HostEvent);
    }
    case "controls": {
      const rev = raw["rev"];
      if (!isUint32(rev)) return fail("controls rev must be a uint32");
      const controls = raw["controls"];
      if (!isPlainObject(controls)) return fail("controls must be an object");
      return ok({ type: "controls", rev, controls: controls as Record<string, JsonValue> });
    }
    case "theme": {
      const theme = raw["theme"];
      if (!isPlainObject(theme)) return fail("theme must be an object");
      return ok({ type: "theme", theme: theme as ThemeTokens });
    }
    case "resize": {
      const width = raw["width"];
      const height = raw["height"];
      const dpr = raw["dpr"];
      if (typeof width !== "number" || typeof height !== "number" || typeof dpr !== "number") {
        return fail("resize needs numbers");
      }
      return ok({ type: "resize", width, height, dpr });
    }
    case "scene.spec": {
      const sceneId = raw["sceneId"];
      if (!isIdentifier(sceneId)) return fail("sceneId must be an identifier");
      const generation = raw["generation"];
      if (!isUint32(generation)) return fail("generation must be a uint32");
      const spec = parseSceneSpec(raw["spec"]);
      if (!spec.ok) return spec;
      if (isProtocolSceneSpec(spec.value) && spec.value.sceneId !== sceneId) {
        return fail("scene spec id does not match the scene");
      }
      return ok({ type: "scene.spec", sceneId, generation, spec: spec.value });
    }
    case "scene.batch": {
      const sceneId = raw["sceneId"];
      if (!isIdentifier(sceneId)) return fail("sceneId must be an identifier");
      const generation = raw["generation"];
      if (!isUint32(generation)) return fail("generation must be a uint32");
      const seq = raw["seq"];
      if (!isUint32(seq)) return fail("seq must be a uint32");
      const bytes = decodeBase64(raw["bytes"]);
      if (!bytes.ok) return bytes;
      return ok({ type: "scene.batch", sceneId, generation, seq, bytes: bytes.value });
    }
    case "scene.command": {
      const sceneId = raw["sceneId"];
      if (!isIdentifier(sceneId)) return fail("sceneId must be an identifier");
      const command = parseSceneCommand(raw["command"]);
      if (!command.ok) return command;
      return ok({ type: "scene.command", sceneId, command: command.value });
    }
    case "audio": {
      const op = raw["op"];
      if (op !== "play" && op !== "stop" && op !== "volume") return fail("unknown audio op");
      const cue = raw["cue"];
      if (typeof cue !== "string" || cue.length > 256) return fail("audio cue must be a string");
      const out: Record<string, unknown> = { type: "audio", op, cue };
      const volume = raw["volume"];
      if (volume !== undefined) {
        if (typeof volume !== "number" || !Number.isFinite(volume)) return fail("audio volume must be a number");
        out["volume"] = Math.min(Math.max(volume, 0), 1);
      }
      const loop = raw["loop"];
      if (loop !== undefined) {
        if (typeof loop !== "boolean") return fail("audio loop must be a boolean");
        out["loop"] = loop;
      }
      const fadeMs = raw["fadeMs"];
      if (fadeMs !== undefined) {
        if (!isUint32(fadeMs) || fadeMs > 60000) return fail("audio fadeMs is out of range");
        out["fadeMs"] = fadeMs;
      }
      const mime = raw["mime"];
      if (mime !== undefined) {
        if (typeof mime !== "string" || mime.length > 128) return fail("audio mime must be a short string");
        out["mime"] = mime;
      }
      const bytes = raw["bytes"];
      if (bytes !== undefined) {
        const decoded = decodeBase64(bytes);
        if (!decoded.ok) return decoded;
        if (decoded.value.byteLength > 8 * 1024 * 1024) return fail("audio bytes exceed the budget");
        out["bytes"] = decoded.value;
      }
      return ok(out as unknown as HostEvent);
    }
    case "error": {
      const message = raw["message"];
      if (typeof message !== "string" || message.length > 4096) return fail("error message must be a string");
      return ok({ type: "error", message });
    }
    case "pong":
      return ok({ type: "pong" });
    default:
      return fail("unknown host event type");
  }
}

function decodeBase64(value: unknown): Valid<ArrayBuffer> {
  if (typeof value !== "string") return fail("batch bytes must be base64 text");
  if (value.length > 32 * 1024 * 1024) return fail("batch bytes exceed the budget");
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    return fail("batch bytes are not base64");
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return ok(bytes.buffer);
}

/** The instance scoped overlay socket; it reconnects with a bounded backoff. */
export class OverlaySocket {
  #options: OverlaySocketOptions;
  #socket: WebSocket | null = null;
  #status: SocketStatus = "idle";
  #attempt = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #closed = false;

  constructor(options: OverlaySocketOptions) {
    this.#options = options;
  }

  get status(): SocketStatus {
    return this.#status;
  }

  connect(): void {
    if (this.#closed) return;
    this.#setStatus("connecting");
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.#options.url);
    } catch (error) {
      this.#options.onError?.("the overlay socket could not be opened");
      this.#scheduleReconnect();
      void error;
      return;
    }
    this.#socket = socket;
    socket.onopen = () => {
      this.#attempt = 0;
      this.#setStatus("open");
      this.send({ type: "hello", instanceId: this.#options.instanceId });
    };
    socket.onmessage = (event: MessageEvent) => {
      if (typeof event.data !== "string") return;
      if (event.data.length > 32 * 1024 * 1024) return;
      let raw: unknown;
      try {
        raw = JSON.parse(event.data);
      } catch {
        this.#options.onError?.("the host sent a message that is not json");
        return;
      }
      const parsed = parseHostEvent(raw);
      if (!parsed.ok) {
        this.#options.onError?.("the host sent an invalid message: " + parsed.error);
        return;
      }
      this.#options.onEvent(parsed.value);
    };
    socket.onerror = () => {
      this.#options.onError?.("the overlay socket failed");
    };
    socket.onclose = () => {
      this.#socket = null;
      this.#setStatus("closed");
      this.#scheduleReconnect();
    };
  }

  send(payload: unknown): boolean {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(payload));
    return true;
  }

  close(): void {
    this.#closed = true;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#socket?.close();
    this.#socket = null;
    this.#setStatus("closed");
  }

  #scheduleReconnect(): void {
    if (this.#closed) return;
    const min = this.#options.minDelayMs ?? 500;
    const max = this.#options.maxDelayMs ?? 15000;
    const delay = Math.min(max, min * 2 ** Math.min(this.#attempt, 6));
    this.#attempt += 1;
    this.#timer = setTimeout(() => this.connect(), delay + Math.floor(Math.random() * 250));
  }

  #setStatus(status: SocketStatus): void {
    if (this.#status === status) return;
    this.#status = status;
    this.#options.onStatus?.(status);
  }
}
