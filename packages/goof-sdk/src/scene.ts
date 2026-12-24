export type { SceneSpec as HostSceneSpec, SceneCommand as HostSceneCommand } from "./host-scene.generated.js";

/** Scene contract. Logic owns the simulation; the shell only draws what these types describe. */
export type QualityTier = "high" | "medium" | "low" | "potato";

export type SceneBackendKind = "pixi-webgl2" | "raw-webgl2" | "canvas2d";

export type SceneRecipePreset =
  | "confetti"
  | "snow"
  | "rain"
  | "starfield"
  | "fireflies"
  | "burst";

export type SceneEmitterShape = "point" | "rect" | "circle" | "fullscreen";

export interface SceneBounds {
  readonly width: number;
  readonly height: number;
}

export interface SceneAtlas {
  readonly asset: string;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly frames?: number;
  readonly columns?: number;
}

export interface SceneSpriteShape {
  readonly shape: "rect" | "circle" | "ring";
  readonly width: number;
  readonly height: number;
  readonly color?: string;
}

export interface SceneEmitter {
  readonly shape: SceneEmitterShape;
  readonly x?: number;
  readonly y?: number;
  readonly w?: number;
  readonly h?: number;
  readonly r?: number;
}

export interface SceneRecipe {
  readonly preset: SceneRecipePreset;
  readonly emitRate?: number;
  readonly lifeMs?: readonly [number, number];
  readonly speed?: readonly [number, number];
  readonly gravity?: readonly [number, number];
  readonly drag?: number;
  readonly spin?: readonly [number, number];
  readonly size?: readonly [number, number];
  readonly alpha?: readonly [number, number];
  readonly colorPalette?: readonly string[];
  readonly emitter?: SceneEmitter;
  readonly maxActive?: number;
}

export interface SceneQuality {
  readonly tier?: "auto" | QualityTier;
  readonly maxInstances?: number;
}

export interface SceneSpec {
  readonly version: 1;
  readonly kind: "visual-recipe" | "sprites";
  readonly capacity: number;
  readonly seed?: number;
  readonly bounds?: SceneBounds;
  readonly atlas?: SceneAtlas;
  readonly sprite?: SceneSpriteShape;
  readonly blend?: "normal" | "add";
  readonly recipe?: SceneRecipe;
  readonly quality?: SceneQuality;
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

export type SceneBatchOpKind = "upsert" | "update" | "remove" | "clear";

/** Column values of one entity. The batch payload carries them as f32 and u8 columns. */
export interface SceneColumnValues {
  readonly x?: number;
  readonly y?: number;
  readonly scale?: number;
  readonly rotationRad?: number;
  readonly rgba?: readonly number[];
  readonly frame?: number;
  readonly depth?: number;
}

export interface SceneBatchOp {
  readonly op: SceneBatchOpKind;
  readonly entityIds?: readonly number[];
  readonly columns?: SceneColumnValues;
}

export interface SceneBatch {
  readonly sceneId: string;
  readonly generation: number;
  readonly seq: number;
  readonly tick: number;
  readonly ops: readonly SceneBatchOp[];
}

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

/** Binary batch frame `GFSB`. Little-endian header, 64 bytes. */
export const SCENE_BATCH_MAGIC = 0x42465347;
export const SCENE_BATCH_VERSION = 1;
export const SCENE_BATCH_HEADER_BYTES = 64;
export const SCENE_BATCH_OP_HEADER_BYTES = 8;
export const SCENE_BATCH_MAX_OPS = 64;
export const SCENE_BATCH_MAX_CAPACITY = 500_000;

export type SceneFit = "contain" | "cover" | "stretch";

export interface SceneRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Envelope the view sends to the shell so the privileged canvas lands in the right rect. */
export interface SceneMountMessage {
  readonly tag: "scene.mount";
  readonly sceneId: string;
  readonly rect: SceneRect;
  readonly z: number;
  readonly fit: SceneFit;
  readonly visible: boolean;
}

export const SCENE_ID_MAX_LENGTH = 64;
export const SCENE_RECT_LIMIT = 100_000;
export const SCENE_Z_LIMIT = 1024;

function isSceneIdChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95 || code === 45
  );
}

export function isValidSceneId(sceneId: unknown): sceneId is string {
  if (typeof sceneId !== "string") return false;
  if (sceneId.length < 1 || sceneId.length > SCENE_ID_MAX_LENGTH) return false;
  for (let index = 0; index < sceneId.length; index += 1) {
    if (!isSceneIdChar(sceneId.charCodeAt(index))) return false;
  }
  return true;
}

function isFiniteWithin(value: unknown, limit: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;
}

export function isValidSceneRect(rect: unknown): rect is SceneRect {
  if (typeof rect !== "object" || rect === null) return false;
  const candidate = rect as Partial<SceneRect>;
  return (
    isFiniteWithin(candidate.x, SCENE_RECT_LIMIT) &&
    isFiniteWithin(candidate.y, SCENE_RECT_LIMIT) &&
    isFiniteWithin(candidate.width, SCENE_RECT_LIMIT) &&
    isFiniteWithin(candidate.height, SCENE_RECT_LIMIT)
  );
}

/** The shell accepts a mount only when every field passes this check. */
export function isValidSceneMount(value: unknown): value is SceneMountMessage {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<SceneMountMessage>;
  if (candidate.tag !== "scene.mount") return false;
  if (!isValidSceneId(candidate.sceneId)) return false;
  if (!isValidSceneRect(candidate.rect)) return false;
  if (!isFiniteWithin(candidate.z, SCENE_Z_LIMIT)) return false;
  if (candidate.fit !== "contain" && candidate.fit !== "cover" && candidate.fit !== "stretch") return false;
  return typeof candidate.visible === "boolean";
}
