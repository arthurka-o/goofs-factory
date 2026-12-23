import {
  checkJsonValue,
  fail,
  isByteLength,
  isFiniteNumber,
  isIdentifier,
  isPlainObject,
  isUint32,
  jsonByteLength,
  ok,
  type Valid,
} from "./validate.js";

export const PROTOCOL_VERSION = 1;

export const LIMITS = {
  string: 4096,
  stack: 16384,
  array: 1024,
  stateBytes: 262144,
  assetBytes: 8388608,
  batchBytes: 16777216,
  rect: 100000,
  z: 1024,
  capacity: 500000,
  opCount: 64,
} as const;

export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };

export type ThemeTokens = Readonly<Record<string, unknown>>;

export type QualityTier = "high" | "medium" | "low" | "potato";

export type SceneBackendKind = "pixi-webgl2" | "raw-webgl2" | "canvas2d";

export type SceneFit = "contain" | "cover" | "stretch";

export type SceneBlend = "normal" | "add";

export type ErrorPhase = "boot" | "render" | "error-boundary" | "unhandled";

export type AudioCode =
  | "played"
  | "blocked"
  | "denied"
  | "not_found"
  | "bad_cue"
  | "rate_limited"
  | "unsupported";

export interface SceneRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SceneAtlasSpec {
  readonly asset: string;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly frames?: number;
  readonly columns?: number;
}

export interface SceneSpriteSpec {
  readonly shape: "rect" | "circle" | "ring";
  readonly width: number;
  readonly height: number;
  readonly color?: string;
}

export interface SceneEmitterSpec {
  readonly shape: "point" | "rect" | "circle" | "fullscreen";
  readonly x?: number;
  readonly y?: number;
  readonly w?: number;
  readonly h?: number;
  readonly r?: number;
}

export interface SceneRecipeSpec {
  readonly preset: "confetti" | "snow" | "rain" | "starfield" | "fireflies" | "burst";
  readonly emitRate?: number;
  readonly lifeMs?: readonly [number, number];
  readonly speed?: readonly [number, number];
  readonly gravity?: readonly [number, number];
  readonly drag?: number;
  readonly spin?: readonly [number, number];
  readonly size?: readonly [number, number];
  readonly alpha?: readonly [number, number];
  readonly colorPalette?: readonly string[];
  readonly emitter?: SceneEmitterSpec;
  readonly maxActive?: number;
}

export interface VisualSceneSpec {
  readonly version: 1;
  readonly kind: "visual-recipe" | "sprites";
  readonly capacity: number;
  readonly seed?: number;
  readonly bounds?: { readonly width: number; readonly height: number };
  readonly atlas?: SceneAtlasSpec;
  readonly sprite?: SceneSpriteSpec;
  readonly blend?: SceneBlend;
  readonly recipe?: SceneRecipeSpec;
  readonly quality?: { readonly tier?: "auto" | QualityTier; readonly maxInstances?: number };
}

export type ProtocolSceneCommand =
  | {
      readonly _tag: "scene.spawn";
      readonly id: string;
      readonly kind: string;
      readonly x: number;
      readonly y: number;
      readonly rotation?: number;
      readonly scale?: number;
    }
  | {
      readonly _tag: "scene.update";
      readonly id: string;
      readonly x?: number;
      readonly y?: number;
      readonly rotation?: number;
      readonly scale?: number;
    }
  | { readonly _tag: "scene.remove"; readonly id: string }
  | { readonly _tag: "scene.clear" }
  | { readonly _tag: "scene.camera"; readonly x: number; readonly y: number; readonly zoom: number }
  | { readonly _tag: "scene.effect"; readonly recipe: string; readonly seed: number };

/** The host artifact contract spec; the overlay runtime normalizes it to a draw spec. */
export interface ProtocolSceneSpec {
  readonly sceneId: string;
  readonly fingerprint: string;
  readonly capacity: number;
  readonly qualityTiers: readonly string[];
  readonly initial: readonly ProtocolSceneCommand[];
}

export type SceneSpec = VisualSceneSpec | ProtocolSceneSpec;

/** Returns true for the host artifact scene spec rather than the visual recipe spec. */
export function isProtocolSceneSpec(spec: SceneSpec): spec is ProtocolSceneSpec {
  return !("version" in spec);
}

/** Normalizes either accepted spec shape into the internal draw specification. */
export function visualSceneSpec(spec: SceneSpec): VisualSceneSpec {
  if (!isProtocolSceneSpec(spec)) return spec;
  return {
    version: 1,
    kind: "sprites",
    capacity: spec.capacity,
    bounds: { width: 1920, height: 1080 },
  };
}

/** The scene id a spec mounts under; only the host contract spec carries one. */
export function sceneSpecId(spec: SceneSpec): string {
  return isProtocolSceneSpec(spec) ? spec.sceneId : "scene-0";
}

export type SceneCommand =
  | {
      readonly op: "emit";
      readonly preset?: "burst" | "confetti";
      readonly x: number;
      readonly y: number;
      readonly count: number;
      readonly seed: number;
      readonly palette?: readonly string[];
    }
  | { readonly op: "clear"; readonly seed?: number }
  | { readonly op: "setQuality"; readonly tier: "auto" | QualityTier; readonly maxInstances?: number }
  | { readonly op: "setVisible"; readonly visible: boolean };

export interface SceneSummary {
  readonly sceneId: string;
  readonly generation: number;
  readonly tick: number;
  readonly seq: number;
  readonly specHash: string;
  readonly qualityTier: QualityTier;
  readonly requestedCount: number;
  readonly visibleCount: number;
  readonly drawnCount: number;
  readonly entityHash: string;
  readonly bounds: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
  readonly layers: readonly { readonly sceneId: string; readonly z: number }[];
  readonly contextLosses: number;
  readonly recoveries: number;
  readonly backend: SceneBackendKind;
}

export interface AudioResult {
  readonly ok: boolean;
  readonly code?: AudioCode;
}

export interface HelloMessage {
  readonly tag: "hello";
  readonly protocol: 1;
  readonly nonce: string;
  readonly theme: ThemeTokens;
  readonly viewport: { readonly width: number; readonly height: number; readonly dpr: number };
}

export interface StateMessage {
  readonly tag: "state";
  readonly rev: number;
  readonly state: JsonValue;
  readonly controls?: Readonly<Record<string, JsonValue>>;
  readonly theme?: ThemeTokens;
}

export interface ControlsMessage {
  readonly tag: "controls";
  readonly rev: number;
  readonly controls: Readonly<Record<string, JsonValue>>;
}

export interface ResizeMessage {
  readonly tag: "resize";
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

export interface ErrorMessage {
  readonly tag: "error";
  readonly phase: ErrorPhase;
  readonly message: string;
  readonly stack?: string;
  readonly componentStack?: string;
}

export interface AudioMessage {
  readonly tag: "audio";
  readonly op: "play" | "stop" | "volume";
  readonly requestId: number;
  readonly cue: string;
  readonly volume?: number;
  readonly loop?: boolean;
  readonly fadeMs?: number;
  readonly result?: AudioResult;
}

export interface SceneMountMessage {
  readonly tag: "scene.mount";
  readonly sceneId: string;
  readonly rect: SceneRect;
  readonly z: number;
  readonly fit: SceneFit;
  readonly visible: boolean;
}

export interface SceneSpecMessage {
  readonly tag: "scene.spec";
  readonly sceneId: string;
  readonly generation: number;
  readonly spec: SceneSpec;
}

export interface SceneBatchMessage {
  readonly tag: "scene.batch";
  readonly sceneId: string;
  readonly generation: number;
  readonly seq: number;
  readonly bytes: ArrayBuffer;
}

export interface SceneSummaryMessage {
  readonly tag: "scene.summary";
  readonly sceneId: string;
  readonly summary: SceneSummary;
}

/** The asset response to asset.request; bytes carry the payload and error reports a refusal. */
export interface AssetDataMessage {
  readonly tag: "asset.data";
  readonly requestId: number;
  readonly assetId: string;
  readonly mime?: string;
  readonly bytes?: ArrayBuffer;
  readonly error?: string;
}

export interface ReadyMessage {
  readonly tag: "ready";
  readonly protocol: 1;
  readonly nonce: string;
  readonly fingerprint: string;
  readonly bundleHash: string;
  readonly usedPrimitives: readonly string[];
  readonly usedAssets: readonly string[];
  readonly usedAudioCues: readonly string[];
}

export interface AssetRequestMessage {
  readonly tag: "asset.request";
  readonly requestId: number;
  readonly assetId: string;
}

export type HostToView =
  | HelloMessage
  | StateMessage
  | ControlsMessage
  | ResizeMessage
  | ErrorMessage
  | AudioMessage
  | SceneMountMessage
  | SceneSpecMessage
  | SceneBatchMessage
  | SceneSummaryMessage
  | AssetDataMessage;

export type ViewToHost =
  | ReadyMessage
  | ErrorMessage
  | AudioMessage
  | SceneMountMessage
  | SceneSpecMessage
  | SceneBatchMessage
  | SceneSummaryMessage
  | AssetRequestMessage;

const ERROR_PHASES: readonly ErrorPhase[] = ["boot", "render", "error-boundary", "unhandled"];
const FITS: readonly SceneFit[] = ["contain", "cover", "stretch"];
const TIERS: readonly QualityTier[] = ["high", "medium", "low", "potato"];
const RECIPE_PRESETS = ["confetti", "snow", "rain", "starfield", "fireflies", "burst"] as const;

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) return false;
  }
  return true;
}

function parseString(value: unknown, max: number): Valid<string> {
  if (typeof value !== "string") return fail("expected a string");
  if (value.length > max) return fail("string exceeds " + max + " characters");
  return ok(value);
}

function parseBoundedNumber(value: unknown, min: number, max: number): Valid<number> {
  if (!isFiniteNumber(value)) return fail("expected a finite number");
  if (value < min || value > max) return fail("number is out of range");
  return ok(value);
}

function parseIdentifier(value: unknown): Valid<string> {
  if (!isIdentifier(value)) return fail("expected an identifier [a-z0-9_-]{1,64}");
  return ok(value);
}

function parseStringArray(value: unknown): Valid<readonly string[]> {
  if (!Array.isArray(value)) return fail("expected an array");
  if (value.length > LIMITS.array) return fail("array exceeds " + LIMITS.array + " entries");
  const out: string[] = [];
  for (const entry of value) {
    const parsed = parseString(entry, LIMITS.string);
    if (!parsed.ok) return parsed;
    out.push(parsed.value);
  }
  return ok(out);
}

function parseJsonRecord(value: unknown): Valid<Readonly<Record<string, JsonValue>>> {
  if (!isPlainObject(value)) return fail("expected an object");
  const error = checkJsonValue(value);
  if (error) return fail(error);
  return ok(value as Record<string, JsonValue>);
}

function parseTheme(value: unknown): Valid<ThemeTokens> {
  if (!isPlainObject(value)) return fail("expected a theme object");
  const error = checkJsonValue(value);
  if (error) return fail(error);
  if (jsonByteLength(value) > LIMITS.stateBytes) return fail("theme exceeds the state budget");
  return ok(value);
}

function parseRect(value: unknown): Valid<SceneRect> {
  if (!isPlainObject(value)) return fail("expected a rect");
  if (!hasOnlyKeys(value, ["x", "y", "width", "height"])) return fail("unknown rect field");
  const x = parseBoundedNumber(value["x"], -LIMITS.rect, LIMITS.rect);
  if (!x.ok) return x;
  const y = parseBoundedNumber(value["y"], -LIMITS.rect, LIMITS.rect);
  if (!y.ok) return y;
  const width = parseBoundedNumber(value["width"], 0, LIMITS.rect);
  if (!width.ok) return width;
  const height = parseBoundedNumber(value["height"], 0, LIMITS.rect);
  if (!height.ok) return height;
  return ok({ x: x.value, y: y.value, width: width.value, height: height.value });
}

function parseTuple(value: unknown, min: number, max: number): Valid<readonly [number, number]> {
  if (!Array.isArray(value) || value.length !== 2) return fail("expected a [min, max] pair");
  const low = parseBoundedNumber(value[0], min, max);
  if (!low.ok) return low;
  const high = parseBoundedNumber(value[1], min, max);
  if (!high.ok) return high;
  return ok([low.value, high.value] as const);
}

function parseEmitter(value: unknown): Valid<SceneEmitterSpec> {
  if (!isPlainObject(value)) return fail("expected an emitter");
  if (!hasOnlyKeys(value, ["shape", "x", "y", "w", "h", "r"])) return fail("unknown emitter field");
  const shape = value["shape"];
  if (shape !== "point" && shape !== "rect" && shape !== "circle" && shape !== "fullscreen") {
    return fail("unknown emitter shape");
  }
  const out: Record<string, unknown> = { shape };
  for (const key of ["x", "y", "w", "h", "r"]) {
    const raw = value[key];
    if (raw === undefined) continue;
    const parsed = parseBoundedNumber(raw, -LIMITS.rect, LIMITS.rect);
    if (!parsed.ok) return parsed;
    out[key] = parsed.value;
  }
  return ok(out as unknown as SceneEmitterSpec);
}

function parseRecipe(value: unknown): Valid<SceneRecipeSpec> {
  if (!isPlainObject(value)) return fail("expected a recipe");
  const allowed = [
    "preset",
    "emitRate",
    "lifeMs",
    "speed",
    "gravity",
    "drag",
    "spin",
    "size",
    "alpha",
    "colorPalette",
    "emitter",
    "maxActive",
  ];
  if (!hasOnlyKeys(value, allowed)) return fail("unknown recipe field");
  const preset = value["preset"];
  if (typeof preset !== "string" || !RECIPE_PRESETS.includes(preset as (typeof RECIPE_PRESETS)[number])) {
    return fail("unknown recipe preset");
  }
  const out: Record<string, unknown> = { preset };
  const emitRate = value["emitRate"];
  if (emitRate !== undefined) {
    const parsed = parseBoundedNumber(emitRate, 0, 10000);
    if (!parsed.ok) return parsed;
    out["emitRate"] = parsed.value;
  }
  for (const key of ["lifeMs", "speed", "gravity", "spin", "size", "alpha"]) {
    const raw = value[key];
    if (raw === undefined) continue;
    const parsed = parseTuple(raw, -100000, 100000);
    if (!parsed.ok) return parsed;
    out[key] = parsed.value;
  }
  const drag = value["drag"];
  if (drag !== undefined) {
    const parsed = parseBoundedNumber(drag, 0, 10);
    if (!parsed.ok) return parsed;
    out["drag"] = parsed.value;
  }
  const maxActive = value["maxActive"];
  if (maxActive !== undefined) {
    const parsed = parseBoundedNumber(maxActive, 0, LIMITS.capacity);
    if (!parsed.ok) return parsed;
    out["maxActive"] = parsed.value;
  }
  const palette = value["colorPalette"];
  if (palette !== undefined) {
    const parsed = parseStringArray(palette);
    if (!parsed.ok) return parsed;
    if (parsed.value.length > 16) return fail("color palette exceeds 16 colours");
    out["colorPalette"] = parsed.value;
  }
  const emitter = value["emitter"];
  if (emitter !== undefined) {
    const parsed = parseEmitter(emitter);
    if (!parsed.ok) return parsed;
    out["emitter"] = parsed.value;
  }
  return ok(out as unknown as SceneRecipeSpec);
}

function parseNonEmptyString(value: unknown, max: number): Valid<string> {
  const parsed = parseString(value, max);
  if (!parsed.ok) return parsed;
  if (parsed.value.length === 0) return fail("expected a non empty string");
  return parsed;
}

function parseProtocolSceneCommand(value: unknown): Valid<ProtocolSceneCommand> {
  if (!isPlainObject(value)) return fail("expected a scene command");
  const tag = value["_tag"];
  if (typeof tag !== "string") return fail("a scene command needs a _tag");
  switch (tag) {
    case "scene.spawn": {
      if (!hasOnlyKeys(value, ["_tag", "id", "kind", "x", "y", "rotation", "scale"])) {
        return fail("unknown scene spawn field");
      }
      const id = parseNonEmptyString(value["id"], 64);
      if (!id.ok) return id;
      const kind = parseNonEmptyString(value["kind"], 64);
      if (!kind.ok) return kind;
      const x = parseBoundedNumber(value["x"], -100000, 100000);
      if (!x.ok) return x;
      const y = parseBoundedNumber(value["y"], -100000, 100000);
      if (!y.ok) return y;
      const out: Record<string, unknown> = { _tag: "scene.spawn", id: id.value, kind: kind.value, x: x.value, y: y.value };
      const rotation = value["rotation"];
      if (rotation !== undefined) {
        const parsed = parseBoundedNumber(rotation, -10000, 10000);
        if (!parsed.ok) return parsed;
        out["rotation"] = parsed.value;
      }
      const scale = value["scale"];
      if (scale !== undefined) {
        const parsed = parseBoundedNumber(scale, 0, 10000);
        if (!parsed.ok) return parsed;
        out["scale"] = parsed.value;
      }
      return ok(out as unknown as ProtocolSceneCommand);
    }
    case "scene.update": {
      if (!hasOnlyKeys(value, ["_tag", "id", "x", "y", "rotation", "scale"])) {
        return fail("unknown scene update field");
      }
      const id = parseNonEmptyString(value["id"], 64);
      if (!id.ok) return id;
      const out: Record<string, unknown> = { _tag: "scene.update", id: id.value };
      const x = value["x"];
      if (x !== undefined) {
        const parsed = parseBoundedNumber(x, -100000, 100000);
        if (!parsed.ok) return parsed;
        out["x"] = parsed.value;
      }
      const y = value["y"];
      if (y !== undefined) {
        const parsed = parseBoundedNumber(y, -100000, 100000);
        if (!parsed.ok) return parsed;
        out["y"] = parsed.value;
      }
      const rotation = value["rotation"];
      if (rotation !== undefined) {
        const parsed = parseBoundedNumber(rotation, -10000, 10000);
        if (!parsed.ok) return parsed;
        out["rotation"] = parsed.value;
      }
      const scale = value["scale"];
      if (scale !== undefined) {
        const parsed = parseBoundedNumber(scale, 0, 10000);
        if (!parsed.ok) return parsed;
        out["scale"] = parsed.value;
      }
      return ok(out as unknown as ProtocolSceneCommand);
    }
    case "scene.remove": {
      if (!hasOnlyKeys(value, ["_tag", "id"])) return fail("unknown scene remove field");
      const id = parseNonEmptyString(value["id"], 64);
      if (!id.ok) return id;
      return ok({ _tag: "scene.remove", id: id.value });
    }
    case "scene.clear": {
      if (!hasOnlyKeys(value, ["_tag"])) return fail("unknown scene clear field");
      return ok({ _tag: "scene.clear" });
    }
    case "scene.camera": {
      if (!hasOnlyKeys(value, ["_tag", "x", "y", "zoom"])) return fail("unknown scene camera field");
      const x = parseBoundedNumber(value["x"], -100000, 100000);
      if (!x.ok) return x;
      const y = parseBoundedNumber(value["y"], -100000, 100000);
      if (!y.ok) return y;
      const zoom = parseBoundedNumber(value["zoom"], 0.01, 100);
      if (!zoom.ok) return zoom;
      return ok({ _tag: "scene.camera", x: x.value, y: y.value, zoom: zoom.value });
    }
    case "scene.effect": {
      if (!hasOnlyKeys(value, ["_tag", "recipe", "seed"])) return fail("unknown scene effect field");
      const recipe = parseNonEmptyString(value["recipe"], 64);
      if (!recipe.ok) return recipe;
      const seed = parseBoundedNumber(value["seed"], 0, 2147483647);
      if (!seed.ok) return seed;
      if (!Number.isInteger(seed.value)) return fail("seed must be an integer");
      return ok({ _tag: "scene.effect", recipe: recipe.value, seed: seed.value });
    }
    default:
      return fail("unknown scene command tag");
  }
}

function parseProtocolSceneSpec(value: Record<string, unknown>): Valid<ProtocolSceneSpec> {
  const allowed = ["sceneId", "fingerprint", "capacity", "qualityTiers", "initial"];
  if (!hasOnlyKeys(value, allowed)) return fail("unknown scene spec field");
  const sceneId = parseIdentifier(value["sceneId"]);
  if (!sceneId.ok) return sceneId;
  const fingerprint = parseNonEmptyString(value["fingerprint"], 64);
  if (!fingerprint.ok) return fingerprint;
  const capacity = parseBoundedNumber(value["capacity"], 1, 1_000_000);
  if (!capacity.ok) return capacity;
  if (!Number.isInteger(capacity.value)) return fail("capacity must be an integer");
  const tiersRaw = value["qualityTiers"];
  if (!Array.isArray(tiersRaw)) return fail("qualityTiers must be an array");
  if (tiersRaw.length > 8) return fail("qualityTiers exceeds 8 entries");
  const qualityTiers: string[] = [];
  for (const entry of tiersRaw) {
    const parsed = parseNonEmptyString(entry, 32);
    if (!parsed.ok) return parsed;
    qualityTiers.push(parsed.value);
  }
  const initialRaw = value["initial"];
  if (!Array.isArray(initialRaw)) return fail("initial must be an array");
  if (initialRaw.length > 256) return fail("initial exceeds 256 commands");
  const initial: ProtocolSceneCommand[] = [];
  for (const entry of initialRaw) {
    const parsed = parseProtocolSceneCommand(entry);
    if (!parsed.ok) return parsed;
    initial.push(parsed.value);
  }
  return ok({
    sceneId: sceneId.value,
    fingerprint: fingerprint.value,
    capacity: capacity.value,
    qualityTiers,
    initial,
  });
}

/** Validates a scene spec against the frozen contract; unknown fields are rejected. */
export function parseSceneSpec(value: unknown): Valid<SceneSpec> {
  if (!isPlainObject(value)) return fail("expected a scene spec");
  if (!("version" in value) && !("kind" in value)) {
    if (
      "sceneId" in value ||
      "fingerprint" in value ||
      "qualityTiers" in value ||
      "initial" in value
    ) {
      return parseProtocolSceneSpec(value);
    }
    return fail("unknown scene spec field");
  }
  const allowed = [
    "version",
    "kind",
    "capacity",
    "seed",
    "bounds",
    "atlas",
    "sprite",
    "blend",
    "recipe",
    "quality",
  ];
  if (!hasOnlyKeys(value, allowed)) return fail("unknown scene spec field");
  if (value["version"] !== 1) return fail("scene spec version must be 1");
  const kind = value["kind"];
  if (kind !== "visual-recipe" && kind !== "sprites") return fail("unknown scene kind");
  const capacity = parseBoundedNumber(value["capacity"], 0, LIMITS.capacity);
  if (!capacity.ok) return capacity;
  if (!Number.isInteger(capacity.value)) return fail("capacity must be an integer");
  const out: Record<string, unknown> = { version: 1, kind, capacity: capacity.value };

  const seed = value["seed"];
  if (seed !== undefined) {
    if (!isUint32(seed)) return fail("seed must be a uint32");
    out["seed"] = seed;
  }
  const bounds = value["bounds"];
  if (bounds !== undefined) {
    if (!isPlainObject(bounds) || !hasOnlyKeys(bounds, ["width", "height"])) {
      return fail("invalid scene bounds");
    }
    const width = parseBoundedNumber(bounds["width"], 1, 100000);
    if (!width.ok) return width;
    const height = parseBoundedNumber(bounds["height"], 1, 100000);
    if (!height.ok) return height;
    out["bounds"] = { width: width.value, height: height.value };
  }
  const atlas = value["atlas"];
  if (atlas !== undefined) {
    if (!isPlainObject(atlas)) return fail("invalid atlas spec");
    if (!hasOnlyKeys(atlas, ["asset", "frameWidth", "frameHeight", "frames", "columns"])) {
      return fail("unknown atlas field");
    }
    const asset = parseIdentifier(atlas["asset"]);
    if (!asset.ok) return asset;
    const frameWidth = parseBoundedNumber(atlas["frameWidth"], 1, 4096);
    if (!frameWidth.ok) return frameWidth;
    const frameHeight = parseBoundedNumber(atlas["frameHeight"], 1, 4096);
    if (!frameHeight.ok) return frameHeight;
    const parsed: Record<string, unknown> = {
      asset: asset.value,
      frameWidth: frameWidth.value,
      frameHeight: frameHeight.value,
    };
    const frames = atlas["frames"];
    if (frames !== undefined) {
      const parsedFrames = parseBoundedNumber(frames, 1, 65536);
      if (!parsedFrames.ok) return parsedFrames;
      parsed["frames"] = parsedFrames.value;
    }
    const columns = atlas["columns"];
    if (columns !== undefined) {
      const parsedColumns = parseBoundedNumber(columns, 1, 65536);
      if (!parsedColumns.ok) return parsedColumns;
      parsed["columns"] = parsedColumns.value;
    }
    out["atlas"] = parsed;
  }
  const sprite = value["sprite"];
  if (sprite !== undefined) {
    if (!isPlainObject(sprite) || !hasOnlyKeys(sprite, ["shape", "width", "height", "color"])) {
      return fail("invalid sprite spec");
    }
    const shape = sprite["shape"];
    if (shape !== "rect" && shape !== "circle" && shape !== "ring") return fail("unknown sprite shape");
    const width = parseBoundedNumber(sprite["width"], 0, 100000);
    if (!width.ok) return width;
    const height = parseBoundedNumber(sprite["height"], 0, 100000);
    if (!height.ok) return height;
    const parsed: Record<string, unknown> = { shape, width: width.value, height: height.value };
    const color = sprite["color"];
    if (color !== undefined) {
      const parsedColor = parseString(color, 64);
      if (!parsedColor.ok) return parsedColor;
      parsed["color"] = parsedColor.value;
    }
    out["sprite"] = parsed;
  }
  const blend = value["blend"];
  if (blend !== undefined) {
    if (blend !== "normal" && blend !== "add") return fail("unknown blend mode");
    out["blend"] = blend;
  }
  const recipe = value["recipe"];
  if (recipe !== undefined) {
    const parsed = parseRecipe(recipe);
    if (!parsed.ok) return parsed;
    out["recipe"] = parsed.value;
  }
  const quality = value["quality"];
  if (quality !== undefined) {
    if (!isPlainObject(quality) || !hasOnlyKeys(quality, ["tier", "maxInstances"])) {
      return fail("invalid quality spec");
    }
    const parsed: Record<string, unknown> = {};
    const tier = quality["tier"];
    if (tier !== undefined) {
      if (tier !== "auto" && !TIERS.includes(tier as QualityTier)) return fail("unknown quality tier");
      parsed["tier"] = tier;
    }
    const maxInstances = quality["maxInstances"];
    if (maxInstances !== undefined) {
      const parsedMax = parseBoundedNumber(maxInstances, 0, LIMITS.capacity);
      if (!parsedMax.ok) return parsedMax;
      parsed["maxInstances"] = parsedMax.value;
    }
    out["quality"] = parsed;
  }
  if (kind === "visual-recipe" && out["seed"] === undefined) return fail("visual-recipe scenes need a seed");
  return ok(out as unknown as SceneSpec);
}

export function parseSceneCommand(value: unknown): Valid<SceneCommand> {
  if (!isPlainObject(value)) return fail("expected a scene command");
  const op = value["op"];
  if (op === "emit") {
    if (!hasOnlyKeys(value, ["op", "preset", "x", "y", "count", "seed", "palette"])) {
      return fail("unknown emit field");
    }
    const x = parseBoundedNumber(value["x"], -LIMITS.rect, LIMITS.rect);
    if (!x.ok) return x;
    const y = parseBoundedNumber(value["y"], -LIMITS.rect, LIMITS.rect);
    if (!y.ok) return y;
    const count = parseBoundedNumber(value["count"], 0, 100000);
    if (!count.ok) return count;
    const seed = value["seed"];
    if (!isUint32(seed)) return fail("emit seed must be a uint32");
    const out: Record<string, unknown> = { op: "emit", x: x.value, y: y.value, count: count.value, seed };
    const preset = value["preset"];
    if (preset !== undefined) {
      if (preset !== "burst" && preset !== "confetti") return fail("unknown emit preset");
      out["preset"] = preset;
    }
    const palette = value["palette"];
    if (palette !== undefined) {
      const parsed = parseStringArray(palette);
      if (!parsed.ok) return parsed;
      if (parsed.value.length > 16) return fail("palette exceeds 16 colours");
      out["palette"] = parsed.value;
    }
    return ok(out as unknown as SceneCommand);
  }
  if (op === "clear") {
    if (!hasOnlyKeys(value, ["op", "seed"])) return fail("unknown clear field");
    const out: Record<string, unknown> = { op: "clear" };
    const seed = value["seed"];
    if (seed !== undefined) {
      if (!isUint32(seed)) return fail("clear seed must be a uint32");
      out["seed"] = seed;
    }
    return ok(out as unknown as SceneCommand);
  }
  if (op === "setQuality") {
    if (!hasOnlyKeys(value, ["op", "tier", "maxInstances"])) return fail("unknown setQuality field");
    const tier = value["tier"];
    if (tier !== "auto" && !TIERS.includes(tier as QualityTier)) return fail("unknown quality tier");
    const out: Record<string, unknown> = { op: "setQuality", tier };
    const maxInstances = value["maxInstances"];
    if (maxInstances !== undefined) {
      const parsed = parseBoundedNumber(maxInstances, 0, LIMITS.capacity);
      if (!parsed.ok) return parsed;
      out["maxInstances"] = parsed.value;
    }
    return ok(out as unknown as SceneCommand);
  }
  if (op === "setVisible") {
    if (!hasOnlyKeys(value, ["op", "visible"])) return fail("unknown setVisible field");
    if (typeof value["visible"] !== "boolean") return fail("visible must be a boolean");
    return ok({ op: "setVisible", visible: value["visible"] });
  }
  return fail("unknown scene command");
}

function parseErrorMessage(value: Record<string, unknown>): Valid<ErrorMessage> {
  if (!hasOnlyKeys(value, ["tag", "phase", "message", "stack", "componentStack"])) {
    return fail("unknown error field");
  }
  const phase = value["phase"];
  if (typeof phase !== "string" || !ERROR_PHASES.includes(phase as ErrorPhase)) {
    return fail("unknown error phase");
  }
  const message = parseString(value["message"], LIMITS.string);
  if (!message.ok) return message;
  const out: Record<string, unknown> = { tag: "error", phase, message: message.value };
  const stack = value["stack"];
  if (stack !== undefined) {
    const parsed = parseString(stack, LIMITS.stack);
    if (!parsed.ok) return parsed;
    out["stack"] = parsed.value;
  }
  const componentStack = value["componentStack"];
  if (componentStack !== undefined) {
    const parsed = parseString(componentStack, LIMITS.stack);
    if (!parsed.ok) return parsed;
    out["componentStack"] = parsed.value;
  }
  return ok(out as unknown as ErrorMessage);
}

function parseAudioMessage(value: Record<string, unknown>): Valid<AudioMessage> {
  if (!hasOnlyKeys(value, ["tag", "op", "requestId", "cue", "volume", "loop", "fadeMs", "result"])) {
    return fail("unknown audio field");
  }
  const op = value["op"];
  if (op !== "play" && op !== "stop" && op !== "volume") return fail("unknown audio op");
  const requestId = value["requestId"];
  if (!isUint32(requestId)) return fail("audio requestId must be a uint32");
  const cue = parseString(value["cue"], LIMITS.string);
  if (!cue.ok) return cue;
  const out: Record<string, unknown> = { tag: "audio", op, requestId, cue: cue.value };
  const volume = value["volume"];
  if (volume !== undefined) {
    const parsed = parseBoundedNumber(volume, 0, 1);
    if (!parsed.ok) return parsed;
    out["volume"] = parsed.value;
  }
  const loop = value["loop"];
  if (loop !== undefined) {
    if (typeof loop !== "boolean") return fail("audio loop must be a boolean");
    out["loop"] = loop;
  }
  const fadeMs = value["fadeMs"];
  if (fadeMs !== undefined) {
    const parsed = parseBoundedNumber(fadeMs, 0, 60000);
    if (!parsed.ok) return parsed;
    out["fadeMs"] = parsed.value;
  }
  const result = value["result"];
  if (result !== undefined) {
    if (!isPlainObject(result) || !hasOnlyKeys(result, ["ok", "code"])) return fail("invalid audio result");
    if (typeof result["ok"] !== "boolean") return fail("audio result ok must be a boolean");
    const parsed: Record<string, unknown> = { ok: result["ok"] };
    const code = result["code"];
    if (code !== undefined) {
      const codes: readonly AudioCode[] = [
        "played",
        "blocked",
        "denied",
        "not_found",
        "bad_cue",
        "rate_limited",
        "unsupported",
      ];
      if (typeof code !== "string" || !codes.includes(code as AudioCode)) return fail("unknown audio code");
      parsed["code"] = code;
    }
    out["result"] = parsed;
  }
  return ok(out as unknown as AudioMessage);
}

function parseSceneMount(value: Record<string, unknown>): Valid<SceneMountMessage> {
  if (!hasOnlyKeys(value, ["tag", "sceneId", "rect", "z", "fit", "visible"])) {
    return fail("unknown scene mount field");
  }
  const sceneId = parseIdentifier(value["sceneId"]);
  if (!sceneId.ok) return sceneId;
  const rect = parseRect(value["rect"]);
  if (!rect.ok) return rect;
  const z = parseBoundedNumber(value["z"], -LIMITS.z, LIMITS.z);
  if (!z.ok) return z;
  const fit = value["fit"];
  if (typeof fit !== "string" || !FITS.includes(fit as SceneFit)) return fail("unknown scene fit");
  const visible = value["visible"];
  if (typeof visible !== "boolean") return fail("scene visible must be a boolean");
  return ok({ tag: "scene.mount", sceneId: sceneId.value, rect: rect.value, z: z.value, fit: fit as SceneFit, visible });
}

function parseSceneSpecMessage(value: Record<string, unknown>): Valid<SceneSpecMessage> {
  if (!hasOnlyKeys(value, ["tag", "sceneId", "generation", "spec"])) return fail("unknown scene spec field");
  const sceneId = parseIdentifier(value["sceneId"]);
  if (!sceneId.ok) return sceneId;
  const generation = value["generation"];
  if (!isUint32(generation)) return fail("scene generation must be a uint32");
  const spec = parseSceneSpec(value["spec"]);
  if (!spec.ok) return spec;
  if (isProtocolSceneSpec(spec.value) && spec.value.sceneId !== sceneId.value) {
    return fail("scene spec id does not match the scene");
  }
  return ok({ tag: "scene.spec", sceneId: sceneId.value, generation, spec: spec.value });
}

function parseSceneBatch(value: Record<string, unknown>): Valid<SceneBatchMessage> {
  if (!hasOnlyKeys(value, ["tag", "sceneId", "generation", "seq", "bytes"])) return fail("unknown scene batch field");
  const sceneId = parseIdentifier(value["sceneId"]);
  if (!sceneId.ok) return sceneId;
  const generation = value["generation"];
  if (!isUint32(generation)) return fail("scene generation must be a uint32");
  const seq = value["seq"];
  if (!isUint32(seq)) return fail("scene seq must be a uint32");
  const bytes = value["bytes"];
  if (!(bytes instanceof ArrayBuffer)) return fail("scene batch bytes must be an ArrayBuffer");
  if (bytes.byteLength > LIMITS.batchBytes) return fail("scene batch exceeds the byte budget");
  return ok({ tag: "scene.batch", sceneId: sceneId.value, generation, seq, bytes });
}

function parseSceneSummaryMessage(value: Record<string, unknown>): Valid<SceneSummaryMessage> {
  if (!hasOnlyKeys(value, ["tag", "sceneId", "summary"])) return fail("unknown scene summary field");
  const sceneId = parseIdentifier(value["sceneId"]);
  if (!sceneId.ok) return sceneId;
  const summary = value["summary"];
  if (!isPlainObject(summary)) return fail("expected a scene summary");
  const parsed = parseSceneSummary(summary);
  if (!parsed.ok) return parsed;
  return ok({ tag: "scene.summary", sceneId: sceneId.value, summary: parsed.value });
}

/** Validates a scene summary that the shell computed or a peer reported. */
export function parseSceneSummary(value: unknown): Valid<SceneSummary> {
  if (!isPlainObject(value)) return fail("expected a scene summary");
  const allowed = [
    "sceneId",
    "generation",
    "tick",
    "seq",
    "specHash",
    "qualityTier",
    "requestedCount",
    "visibleCount",
    "drawnCount",
    "entityHash",
    "bounds",
    "layers",
    "contextLosses",
    "recoveries",
    "backend",
  ];
  if (!hasOnlyKeys(value, allowed)) return fail("unknown scene summary field");
  const sceneId = parseIdentifier(value["sceneId"]);
  if (!sceneId.ok) return sceneId;
  const generation = value["generation"];
  if (!isUint32(generation)) return fail("generation must be a uint32");
  const tick = value["tick"];
  if (!isUint32(tick)) return fail("tick must be a uint32");
  const seq = value["seq"];
  if (!isUint32(seq)) return fail("seq must be a uint32");
  const specHash = parseString(value["specHash"], 64);
  if (!specHash.ok) return specHash;
  const tier = value["qualityTier"];
  if (typeof tier !== "string" || !TIERS.includes(tier as QualityTier)) return fail("unknown quality tier");
  const requested = value["requestedCount"];
  if (!isByteLength(requested)) return fail("requestedCount must be an integer");
  const visible = value["visibleCount"];
  if (!isByteLength(visible)) return fail("visibleCount must be an integer");
  const drawn = value["drawnCount"];
  if (!isByteLength(drawn)) return fail("drawnCount must be an integer");
  const entityHash = parseString(value["entityHash"], 64);
  if (!entityHash.ok) return entityHash;
  const bounds = value["bounds"];
  if (!isPlainObject(bounds) || !hasOnlyKeys(bounds, ["minX", "minY", "maxX", "maxY"])) {
    return fail("invalid summary bounds");
  }
  const minX = parseBoundedNumber(bounds["minX"], -LIMITS.rect, LIMITS.rect);
  if (!minX.ok) return minX;
  const minY = parseBoundedNumber(bounds["minY"], -LIMITS.rect, LIMITS.rect);
  if (!minY.ok) return minY;
  const maxX = parseBoundedNumber(bounds["maxX"], -LIMITS.rect, LIMITS.rect);
  if (!maxX.ok) return maxX;
  const maxY = parseBoundedNumber(bounds["maxY"], -LIMITS.rect, LIMITS.rect);
  if (!maxY.ok) return maxY;
  const layers = value["layers"];
  if (!Array.isArray(layers) || layers.length > LIMITS.array) return fail("invalid summary layers");
  const parsedLayers: { sceneId: string; z: number }[] = [];
  for (const layer of layers) {
    if (!isPlainObject(layer) || !hasOnlyKeys(layer, ["sceneId", "z"])) return fail("invalid summary layer");
    const layerId = parseIdentifier(layer["sceneId"]);
    if (!layerId.ok) return layerId;
    const layerZ = parseBoundedNumber(layer["z"], -LIMITS.z, LIMITS.z);
    if (!layerZ.ok) return layerZ;
    parsedLayers.push({ sceneId: layerId.value, z: layerZ.value });
  }
  const contextLosses = value["contextLosses"];
  if (!isByteLength(contextLosses)) return fail("contextLosses must be an integer");
  const recoveries = value["recoveries"];
  if (!isByteLength(recoveries)) return fail("recoveries must be an integer");
  const backend = value["backend"];
  if (backend !== "pixi-webgl2" && backend !== "raw-webgl2" && backend !== "canvas2d") {
    return fail("unknown scene backend");
  }
  return ok({
    sceneId: sceneId.value,
    generation,
    tick,
    seq,
    specHash: specHash.value,
    qualityTier: tier as QualityTier,
    requestedCount: requested,
    visibleCount: visible,
    drawnCount: drawn,
    entityHash: entityHash.value,
    bounds: { minX: minX.value, minY: minY.value, maxX: maxX.value, maxY: maxY.value },
    layers: parsedLayers,
    contextLosses,
    recoveries,
    backend,
  });
}

/** Validates a message sent by the view iframe. Unknown fields and wrong types fail closed. */
export function parseViewToHost(raw: unknown): Valid<ViewToHost> {
  if (!isPlainObject(raw)) return fail("message must be an object");
  const tag = raw["tag"];
  switch (tag) {
    case "ready": {
      if (!hasOnlyKeys(raw, ["tag", "protocol", "nonce", "fingerprint", "bundleHash", "usedPrimitives", "usedAssets", "usedAudioCues"])) {
        return fail("unknown ready field");
      }
      if (raw["protocol"] !== 1) return fail("unsupported protocol version");
      const nonce = parseString(raw["nonce"], 64);
      if (!nonce.ok) return nonce;
      const fingerprint = parseString(raw["fingerprint"], 128);
      if (!fingerprint.ok) return fingerprint;
      const bundleHash = parseString(raw["bundleHash"], 128);
      if (!bundleHash.ok) return bundleHash;
      const primitives = parseStringArray(raw["usedPrimitives"]);
      if (!primitives.ok) return primitives;
      const assets = parseStringArray(raw["usedAssets"]);
      if (!assets.ok) return assets;
      const cues = parseStringArray(raw["usedAudioCues"]);
      if (!cues.ok) return cues;
      return ok({
        tag: "ready",
        protocol: 1,
        nonce: nonce.value,
        fingerprint: fingerprint.value,
        bundleHash: bundleHash.value,
        usedPrimitives: primitives.value,
        usedAssets: assets.value,
        usedAudioCues: cues.value,
      });
    }
    case "error":
      return parseErrorMessage(raw);
    case "audio":
      return parseAudioMessage(raw);
    case "scene.mount":
      return parseSceneMount(raw);
    case "scene.spec":
      return parseSceneSpecMessage(raw);
    case "scene.batch":
      return parseSceneBatch(raw);
    case "scene.summary":
      return parseSceneSummaryMessage(raw);
    case "asset.request": {
      if (!hasOnlyKeys(raw, ["tag", "requestId", "assetId"])) return fail("unknown asset request field");
      const requestId = raw["requestId"];
      if (!isUint32(requestId)) return fail("asset requestId must be a uint32");
      const assetId = parseIdentifier(raw["assetId"]);
      if (!assetId.ok) return assetId;
      return ok({ tag: "asset.request", requestId, assetId: assetId.value });
    }
    default:
      return fail("unknown message tag");
  }
}

/** Validates a message the shell sends to the view iframe. */
export function parseHostToView(raw: unknown): Valid<HostToView> {
  if (!isPlainObject(raw)) return fail("message must be an object");
  const tag = raw["tag"];
  switch (tag) {
    case "hello": {
      if (!hasOnlyKeys(raw, ["tag", "protocol", "nonce", "theme", "viewport"])) return fail("unknown hello field");
      if (raw["protocol"] !== 1) return fail("unsupported protocol version");
      const nonce = parseString(raw["nonce"], 64);
      if (!nonce.ok) return nonce;
      const theme = parseTheme(raw["theme"]);
      if (!theme.ok) return theme;
      const viewport = raw["viewport"];
      if (!isPlainObject(viewport) || !hasOnlyKeys(viewport, ["width", "height", "dpr"])) {
        return fail("invalid viewport");
      }
      const width = parseBoundedNumber(viewport["width"], 0, 100000);
      if (!width.ok) return width;
      const height = parseBoundedNumber(viewport["height"], 0, 100000);
      if (!height.ok) return height;
      const dpr = parseBoundedNumber(viewport["dpr"], 1, 3);
      if (!dpr.ok) return dpr;
      return ok({ tag: "hello", protocol: 1, nonce: nonce.value, theme: theme.value, viewport: { width: width.value, height: height.value, dpr: dpr.value } });
    }
    case "state": {
      if (!hasOnlyKeys(raw, ["tag", "rev", "state", "controls", "theme"])) return fail("unknown state field");
      const rev = raw["rev"];
      if (!isUint32(rev)) return fail("state rev must be a uint32");
      const stateError = checkJsonValue(raw["state"]);
      if (stateError) return fail(stateError);
      if (jsonByteLength(raw["state"]) > LIMITS.stateBytes) return fail("state exceeds 256 KiB");
      const out: Record<string, unknown> = { tag: "state", rev, state: raw["state"] };
      const controls = raw["controls"];
      if (controls !== undefined) {
        const parsed = parseJsonRecord(controls);
        if (!parsed.ok) return parsed;
        out["controls"] = parsed.value;
      }
      const theme = raw["theme"];
      if (theme !== undefined) {
        const parsed = parseTheme(theme);
        if (!parsed.ok) return parsed;
        out["theme"] = parsed.value;
      }
      return ok(out as unknown as StateMessage);
    }
    case "controls": {
      if (!hasOnlyKeys(raw, ["tag", "rev", "controls"])) return fail("unknown controls field");
      const rev = raw["rev"];
      if (!isUint32(rev)) return fail("controls rev must be a uint32");
      const controls = parseJsonRecord(raw["controls"]);
      if (!controls.ok) return controls;
      return ok({ tag: "controls", rev, controls: controls.value });
    }
    case "resize": {
      if (!hasOnlyKeys(raw, ["tag", "width", "height", "dpr"])) return fail("unknown resize field");
      const width = parseBoundedNumber(raw["width"], 0, 100000);
      if (!width.ok) return width;
      const height = parseBoundedNumber(raw["height"], 0, 100000);
      if (!height.ok) return height;
      const dpr = parseBoundedNumber(raw["dpr"], 1, 3);
      if (!dpr.ok) return dpr;
      return ok({ tag: "resize", width: width.value, height: height.value, dpr: dpr.value });
    }
    case "error":
      return parseErrorMessage(raw);
    case "audio":
      return parseAudioMessage(raw);
    case "scene.mount":
      return parseSceneMount(raw);
    case "scene.spec":
      return parseSceneSpecMessage(raw);
    case "scene.batch":
      return parseSceneBatch(raw);
    case "scene.summary":
      return parseSceneSummaryMessage(raw);
    case "asset.data": {
      if (!hasOnlyKeys(raw, ["tag", "requestId", "assetId", "mime", "bytes", "error"])) {
        return fail("unknown asset data field");
      }
      const requestId = raw["requestId"];
      if (!isUint32(requestId)) return fail("asset requestId must be a uint32");
      const assetId = parseIdentifier(raw["assetId"]);
      if (!assetId.ok) return assetId;
      const out: Record<string, unknown> = { tag: "asset.data", requestId, assetId: assetId.value };
      const bytes = raw["bytes"];
      const error = raw["error"];
      if (bytes === undefined && error === undefined) return fail("asset data needs bytes or an error");
      if (bytes !== undefined) {
        if (!(bytes instanceof ArrayBuffer)) return fail("asset bytes must be an ArrayBuffer");
        if (bytes.byteLength > LIMITS.assetBytes) return fail("asset bytes exceed the budget");
        out["bytes"] = bytes;
      }
      const mime = raw["mime"];
      if (mime !== undefined) {
        const parsed = parseString(mime, 128);
        if (!parsed.ok) return parsed;
        out["mime"] = parsed.value;
      }
      if (error !== undefined) {
        const parsed = parseString(error, 128);
        if (!parsed.ok) return parsed;
        out["error"] = parsed.value;
      }
      return ok(out as unknown as AssetDataMessage);
    }
    default:
      return fail("unknown message tag");
  }
}
