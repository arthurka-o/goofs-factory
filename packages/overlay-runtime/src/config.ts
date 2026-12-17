import {
  checkJsonValue,
  fail,
  isPlainObject,
  isUint32,
  jsonByteLength,
  ok,
  type Valid,
} from "./validate.js";
import { SHELL_CONFIG_ELEMENT_ID } from "./csp.js";
import {
  LIMITS,
  parseSceneSpec,
  type JsonValue,
  type QualityTier,
  type SceneBackendKind,
  type SceneSpec,
  type ThemeTokens,
} from "./protocol.js";

export interface AssetDescriptor {
  readonly mime: string;
  readonly bytes?: number;
  readonly sha256?: string;
  readonly url?: string;
}

export interface OverlayBootConfig {
  readonly instanceId: string;
  readonly nonce: string;
  readonly viewScriptUrl: string;
  readonly initialState: JsonValue;
  readonly controls: Readonly<Record<string, JsonValue>>;
  readonly sceneSpec?: SceneSpec;
  readonly theme: ThemeTokens;
  readonly wsUrl?: string;
  readonly audioEnabled: boolean;
  readonly assets?: Readonly<Record<string, AssetDescriptor>>;
  readonly audioCues?: readonly string[];
  readonly backend?: SceneBackendKind | "auto";
  readonly quality?: QualityTier | "auto";
}

const BACKENDS: readonly (SceneBackendKind | "auto")[] = ["auto", "pixi-webgl2", "raw-webgl2", "canvas2d"];
const TIERS: readonly (QualityTier | "auto")[] = ["auto", "high", "medium", "low", "potato"];

function parseUrl(value: unknown, field: string, schemes: readonly string[]): Valid<string> {
  if (typeof value !== "string") return fail(field + " must be a string");
  if (value.length === 0 || value.length > 4096) return fail(field + " has an invalid length");
  const lower = value.toLowerCase();
  for (const scheme of schemes) {
    if (lower.startsWith(scheme)) return ok(value);
  }
  if (lower.startsWith("/") || lower.startsWith("./") || lower.startsWith("../")) return ok(value);
  return fail(field + " must use " + schemes.join(" or ") + " or a relative path");
}

function parseJsonValue(value: unknown, field: string): Valid<JsonValue> {
  const error = checkJsonValue(value);
  if (error) return fail(field + ": " + error);
  if (jsonByteLength(value) > LIMITS.stateBytes) return fail(field + " exceeds 256 KiB");
  return ok(value as JsonValue);
}

/** Validates the host provided boot configuration; unknown fields are rejected. */
export function parseBootConfig(raw: unknown): Valid<OverlayBootConfig> {
  if (!isPlainObject(raw)) return fail("the boot config must be an object");
  const allowed = [
    "instanceId",
    "nonce",
    "viewScriptUrl",
    "initialState",
    "controls",
    "sceneSpec",
    "theme",
    "wsUrl",
    "audioEnabled",
    "assets",
    "audioCues",
    "backend",
    "quality",
  ];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) return fail("unknown boot config field: " + key);
  }
  const instanceId = raw["instanceId"];
  if (typeof instanceId !== "string" || instanceId.length === 0 || instanceId.length > 64) {
    return fail("instanceId must be a short string");
  }
  const viewScriptUrl = parseUrl(raw["viewScriptUrl"], "viewScriptUrl", ["http://", "https://"]);
  if (!viewScriptUrl.ok) return viewScriptUrl;
  const initialState = parseJsonValue(raw["initialState"], "initialState");
  if (!initialState.ok) return initialState;
  const controlsRaw = raw["controls"];
  if (!isPlainObject(controlsRaw)) return fail("controls must be an object");
  const controls = parseJsonValue(controlsRaw, "controls");
  if (!controls.ok) return controls;
  const theme = parseJsonValue(raw["theme"], "theme");
  if (!theme.ok) return theme;

  const out: Record<string, unknown> = {
    instanceId,
    nonce: "",
    viewScriptUrl: viewScriptUrl.value,
    initialState: initialState.value,
    controls: controls.value,
    theme: theme.value,
    audioEnabled: raw["audioEnabled"] === true,
  };

  const nonce = raw["nonce"];
  if (nonce !== undefined) {
    if (typeof nonce !== "string" || !/^[0-9a-f]{32}$/.test(nonce)) {
      return fail("nonce must be 32 lowercase hex characters");
    }
    out["nonce"] = nonce;
  }
  const sceneSpec = raw["sceneSpec"];
  if (sceneSpec !== undefined) {
    const parsed = parseSceneSpec(sceneSpec);
    if (!parsed.ok) return parsed;
    out["sceneSpec"] = parsed.value;
  }
  const wsUrl = raw["wsUrl"];
  if (wsUrl !== undefined) {
    const parsed = parseUrl(wsUrl, "wsUrl", ["ws://", "wss://"]);
    if (!parsed.ok) return parsed;
    out["wsUrl"] = parsed.value;
  }
  const assets = raw["assets"];
  if (assets !== undefined) {
    if (!isPlainObject(assets)) return fail("assets must be an object");
    const parsed: Record<string, AssetDescriptor> = {};
    for (const [id, descriptor] of Object.entries(assets)) {
      if (!isPlainObject(descriptor)) return fail("asset " + id + " must be an object");
      if (!isPlainObject(descriptor) || !("mime" in descriptor)) return fail("asset " + id + " needs a mime");
      const mime = descriptor["mime"];
      if (typeof mime !== "string" || mime.length > 128) return fail("asset " + id + " has an invalid mime");
      const entry: Record<string, unknown> = { mime };
      const bytes = descriptor["bytes"];
      if (bytes !== undefined) {
        if (!isUint32(bytes)) return fail("asset " + id + " has an invalid byte count");
        entry["bytes"] = bytes;
      }
      const sha256 = descriptor["sha256"];
      if (sha256 !== undefined) {
        if (typeof sha256 !== "string" || sha256.length > 128) return fail("asset " + id + " has an invalid digest");
        entry["sha256"] = sha256;
      }
      const url = descriptor["url"];
      if (url !== undefined) {
        const parsedUrl = parseUrl(url, "asset " + id + " url", ["http://", "https://", "blob:"]);
        if (!parsedUrl.ok) return parsedUrl;
        entry["url"] = parsedUrl.value;
      }
      parsed[id] = entry as unknown as AssetDescriptor;
    }
    out["assets"] = parsed;
  }
  const audioCues = raw["audioCues"];
  if (audioCues !== undefined) {
    if (!Array.isArray(audioCues)) return fail("audioCues must be an array");
    if (audioCues.length > LIMITS.array) return fail("audioCues exceeds the array budget");
    const cues: string[] = [];
    for (const cue of audioCues) {
      if (typeof cue !== "string" || cue.length === 0 || cue.length > 256) {
        return fail("audio cue names must be short strings");
      }
      cues.push(cue);
    }
    out["audioCues"] = cues;
  }
  const backend = raw["backend"];
  if (backend !== undefined) {
    if (typeof backend !== "string" || !BACKENDS.includes(backend as SceneBackendKind | "auto")) {
      return fail("unknown scene backend");
    }
    out["backend"] = backend;
  }
  const quality = raw["quality"];
  if (quality !== undefined) {
    if (typeof quality !== "string" || !TIERS.includes(quality as QualityTier | "auto")) {
      return fail("unknown quality tier");
    }
    out["quality"] = quality;
  }
  return ok(out as unknown as OverlayBootConfig);
}

/**
 * Reads the host provided boot configuration: the global the desktop injects, or the json data
 * block of the shell document.
 */
export function readBootConfig(scope: Window, documentRef?: Document): Valid<OverlayBootConfig> {
  const injected = (scope as unknown as { __GOOFS_OVERLAY_CONFIG__?: unknown }).__GOOFS_OVERLAY_CONFIG__;
  if (injected !== undefined) return parseBootConfig(injected);
  const doc = documentRef ?? scope.document;
  const element = doc?.getElementById(SHELL_CONFIG_ELEMENT_ID);
  if (!element) return fail("the overlay boot config is missing");
  let parsed: unknown;
  try {
    parsed = JSON.parse(element.textContent ?? "null");
  } catch {
    return fail("the overlay boot config is not valid json");
  }
  return parseBootConfig(parsed);
}

/** Returns 128 random bits as lowercase hex. */
export function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}
