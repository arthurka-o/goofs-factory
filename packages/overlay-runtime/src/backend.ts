import type { SceneBackendKind, SceneFit, SceneRect } from "./protocol.js";

/** One instance is eight 32 bit slots: x, y, scale, rotation, rgba, frame, depth, padding. */
export const INSTANCE_SLOTS = 8;
export const INSTANCE_BYTES = INSTANCE_SLOTS * 4;

export interface InstanceBuffer {
  /** The packed instance memory; eight slots per instance. */
  readonly bytes: ArrayBuffer;
  /** A float view over the same memory. */
  readonly floats: Float32Array;
  /** A uint32 view over the same memory. */
  readonly words: Uint32Array;
  readonly count: number;
}

export interface SceneDrawData {
  readonly sceneId: string;
  readonly instances: InstanceBuffer;
  readonly rect: SceneRect;
  readonly fit: SceneFit;
  /** The fit mapping of the design bounds into the rect, in css pixels. */
  readonly transform: { readonly offsetX: number; readonly offsetY: number; readonly scaleX: number; readonly scaleY: number };
  readonly bounds: { readonly width: number; readonly height: number };
  readonly sprite: {
    readonly shape: "rect" | "circle" | "ring";
    readonly width: number;
    readonly height: number;
    readonly color: string;
  };
  readonly atlas?: AtlasTexture;
  readonly blend: "normal" | "add";
  readonly visible: boolean;
}

export interface AtlasTexture {
  readonly width: number;
  readonly height: number;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly frames: number;
  readonly columns: number;
  readonly bitmap: ImageBitmap | HTMLImageElement | HTMLCanvasElement;
}

export interface SceneBackend {
  readonly kind: SceneBackendKind;
  /** The largest entity count the backend can draw; the renderer reports unavailable above it. */
  readonly maxInstances: number;
  init(canvas: HTMLCanvasElement, resolution: number): Promise<void>;
  resize(cssWidth: number, cssHeight: number, resolution: number): void;
  setAtlas(sceneId: string, atlas: AtlasTexture): void;
  clearAtlas(sceneId: string): void;
  draw(scenes: readonly SceneDrawData[], nowMs: number): void;
  dispose(): void;
}
