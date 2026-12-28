import {
  INSTANCE_SLOTS,
  type AtlasTexture,
  type InstanceBuffer,
  type SceneBackend,
  type SceneDrawData,
} from "./backend.js";
import { Canvas2dBackend } from "./backends/canvas2d.js";
import { RawWebglBackend } from "./backends/raw-webgl.js";
import {
  decodeGfsb,
  FLAG_VISIBLE_DEFAULT,
  OP_CLEAR,
  OP_REMOVE,
  OP_UPDATE,
  OP_UPSERT,
  type GfsbFrame,
} from "./gfsb.js";
import { Fnv1a64, hashCanonicalJson } from "./hash.js";
import { createRecipeSim, emitBurst, stepRecipe, type RecipeSim } from "./recipe.js";
import { isProtocolSceneSpec, LIMITS, visualSceneSpec } from "./protocol.js";
import type {
  QualityTier,
  SceneBackendKind,
  SceneCommand,
  SceneFit,
  SceneRect,
  SceneSpec,
  SceneSummary,
  VisualSceneSpec,
} from "./protocol.js";

export type SceneStatus = "ready" | "degraded" | "context-lost" | "unavailable";

export type SceneEvent =
  | { readonly type: "backend"; readonly backend: SceneBackendKind }
  | { readonly type: "context-lost"; readonly sceneIds: readonly string[] }
  | { readonly type: "recovered"; readonly backend: SceneBackendKind }
  | { readonly type: "tier"; readonly tier: QualityTier }
  | { readonly type: "status"; readonly sceneId: string; readonly status: SceneStatus }
  | { readonly type: "error"; readonly message: string };

export interface BatchResult {
  readonly ok: boolean;
  readonly applied: number;
  readonly ignored: number;
  readonly error?: string;
}

export interface SceneRendererOptions {
  readonly canvas: HTMLCanvasElement;
  readonly onEvent?: (event: SceneEvent) => void;
  readonly onResync?: (sceneId: string) => void;
  readonly baseUrl?: string;
  readonly pixiBackendUrl?: string;
  readonly preferredBackend?: SceneBackendKind | "auto";
  readonly initialTier?: QualityTier | "auto";
}

interface TierSettings {
  readonly ratio: number;
  readonly maxDpr: number;
  readonly recipeHz: number;
  readonly drawScale: number;
}

export const QUALITY_TIERS: Readonly<Record<QualityTier, TierSettings>> = {
  high: { ratio: 1, maxDpr: 2, recipeHz: 60, drawScale: 1 },
  medium: { ratio: 0.6, maxDpr: 1.5, recipeHz: 30, drawScale: 0.75 },
  low: { ratio: 0.3, maxDpr: 1, recipeHz: 30, drawScale: 0.5 },
  potato: { ratio: 0.1, maxDpr: 1, recipeHz: 15, drawScale: 0.35 },
};

const TIER_ORDER: readonly QualityTier[] = ["high", "medium", "low", "potato"];

interface SceneRuntime {
  id: string;
  generation: number;
  spec: SceneSpec;
  visual: VisualSceneSpec;
  specHash: string;
  tick: number;
  seq: number;
  capacity: number;
  slotsAllocated: number;
  nextSlot: number;
  ids: Uint32Array;
  xs: Float32Array;
  ys: Float32Array;
  scales: Float32Array;
  rotations: Float32Array;
  colors: Uint32Array;
  frames: Uint16Array;
  depths: Float32Array;
  flags: Uint8Array;
  slots: Int32Array;
  liveCount: number;
  slotOf: Map<number, number>;
  freeSlots: Int32Array;
  freeTop: number;
  rect: SceneRect;
  z: number;
  fit: SceneFit;
  visible: boolean;
  status: SceneStatus;
  atlas?: AtlasTexture;
  recipe?: RecipeSim;
  buffer: { bytes: ArrayBuffer; floats: Float32Array; words: Uint32Array; capacity: number };
  dirty: boolean;
  contextLosses: number;
  recoveries: number;
  lastDrawCount: number;
}

function emptyRect(): SceneRect {
  return { x: 0, y: 0, width: 0, height: 0 };
}

function emptyScene(id: string, rect: SceneRect, z: number, fit: SceneFit, visible: boolean): SceneRuntime {
  const baseSpec: VisualSceneSpec = { version: 1, kind: "sprites", capacity: 0 };
  return {
    id,
    generation: 0,
    spec: baseSpec,
    visual: baseSpec,
    specHash: hashCanonicalJson(baseSpec),
    tick: 0,
    seq: 0,
    capacity: 0,
    slotsAllocated: 0,
    nextSlot: 0,
    ids: new Uint32Array(0),
    xs: new Float32Array(0),
    ys: new Float32Array(0),
    scales: new Float32Array(0),
    rotations: new Float32Array(0),
    colors: new Uint32Array(0),
    frames: new Uint16Array(0),
    depths: new Float32Array(0),
    flags: new Uint8Array(0),
    slots: new Int32Array(0),
    liveCount: 0,
    slotOf: new Map(),
    freeSlots: new Int32Array(0),
    freeTop: 0,
    rect,
    z,
    fit,
    visible,
    status: "ready",
    buffer: { bytes: new ArrayBuffer(0), floats: new Float32Array(0), words: new Uint32Array(0), capacity: 0 },
    dirty: true,
    contextLosses: 0,
    recoveries: 0,
    lastDrawCount: 0,
  };
}

const BACKEND_TIMEOUT_MS = 5_000;

export class SceneRenderer {
  #canvas: HTMLCanvasElement;
  #options: SceneRendererOptions;
  #backend: SceneBackend | null = null;
  #backendKind: SceneBackendKind | null = null;
  #unavailable = false;
  #scenes = new Map<string, SceneRuntime>();
  #viewport = { width: 1920, height: 1080, dpr: 1 };
  #tier: QualityTier = "high";
  #pinnedTier: QualityTier | null = null;
  #ema = 0;
  #lastFrameMs = 0;
  #windowStart = 0;
  #slowWindows = 0;
  #fastSince = 0;
  #blockedSince: number | null = null;
  #disposed = false;
  #rebuilding: Promise<void> | null = null;

  constructor(options: SceneRendererOptions) {
    this.#options = options;
    this.#canvas = options.canvas;
    this.#canvas.addEventListener("webglcontextlost", this.#onContextLost);
    this.#canvas.addEventListener("webglcontextrestored", this.#onContextRestored);
    if (options.initialTier && options.initialTier !== "auto") {
      this.#tier = options.initialTier;
      this.#pinnedTier = options.initialTier;
    }
  }

  get backend(): SceneBackendKind | null {
    return this.#backendKind;
  }

  get unavailable(): boolean {
    return this.#unavailable || (this.#blockedSince !== null && performance.now() - this.#blockedSince >= BACKEND_TIMEOUT_MS);
  }

  get tier(): QualityTier {
    return this.#tier;
  }

  /** Picks the fastest backend that initialises: pixi, then raw webgl2, then canvas2d. */
  async init(): Promise<SceneBackendKind | null> {
    this.#blockedSince ??= performance.now();
    const preferred = this.#options.preferredBackend ?? "auto";
    const order: SceneBackendKind[] =
      preferred === "auto"
        ? ["pixi-webgl2", "raw-webgl2", "canvas2d"]
        : preferred === "pixi-webgl2"
          ? ["pixi-webgl2", "raw-webgl2", "canvas2d"]
          : preferred === "raw-webgl2"
            ? ["raw-webgl2", "pixi-webgl2", "canvas2d"]
            : ["canvas2d", "raw-webgl2", "pixi-webgl2"];

    for (const kind of order) {
      const backend = await this.#createBackend(kind);
      if (this.#disposed) return null;
      if (!backend) continue;
      try {
        await backend.init(this.#canvas, this.#resolution());
        if (this.#disposed) {
          backend.dispose();
          return null;
        }
        this.#blockedSince = null;
        this.#backend = backend;
        this.#backendKind = kind;
        this.#unavailable = false;
        this.#applyViewport();
        for (const scene of this.#scenes.values()) {
          if (scene.atlas) backend.setAtlas(scene.id, scene.atlas);
          this.#updateStatus(scene);
        }
        this.#emit({ type: "backend", backend: kind });
        return kind;
      } catch (error) {
        if (this.#disposed) return null;
        this.#emit({ type: "error", message: "backend " + kind + " failed: " + describe(error) });
      }
    }
    this.#unavailable = true;
    this.#emit({ type: "error", message: "no scene backend could be initialised" });
    return null;
  }

  setViewport(width: number, height: number, dpr: number): void {
    this.#viewport = { width, height, dpr: Math.min(Math.max(dpr, 1), 3) };
    this.#applyViewport();
  }

  upsertScene(sceneId: string, generation: number, spec: SceneSpec): boolean {
    const visual = visualSceneSpec(spec);
    const specHash = hashCanonicalJson(spec);
    const existing = this.#scenes.get(sceneId);
    if (existing && existing.generation === generation) {
      existing.spec = spec;
      existing.visual = visual;
      existing.specHash = specHash;
      existing.capacity = visual.capacity;
      existing.recipe = visual.kind === "visual-recipe" ? createRecipeSim(visual) : undefined;
      existing.dirty = true;
      return false;
    }
    let scene: SceneRuntime;
    if (existing) {
      scene = existing;
      this.#clearEntities(scene);
      scene.seq = 0;
      scene.tick = 0;
      scene.lastDrawCount = 0;
    } else {
      scene = emptyScene(sceneId, emptyRect(), 0, "contain", true);
    }
    scene.generation = generation;
    scene.spec = spec;
    scene.visual = visual;
    scene.specHash = specHash;
    scene.capacity = visual.capacity;
    scene.recipe = visual.kind === "visual-recipe" ? createRecipeSim(visual) : undefined;
    scene.dirty = true;
    this.#scenes.set(sceneId, scene);
    if (this.#backend && scene.atlas) this.#backend.setAtlas(sceneId, scene.atlas);
    return true;
  }

  setMount(sceneId: string, rect: SceneRect, z: number, fit: SceneFit, visible: boolean): void {
    const scene = this.#scenes.get(sceneId) ?? emptyScene(sceneId, rect, z, fit, visible);
    scene.rect = rect;
    scene.z = z;
    scene.fit = fit;
    scene.visible = visible;
    this.#scenes.set(sceneId, scene);
  }

  setAtlas(sceneId: string, atlas: AtlasTexture): void {
    const scene = this.#scenes.get(sceneId);
    if (!scene) return;
    scene.atlas = atlas;
    this.#backend?.setAtlas(sceneId, atlas);
  }

  resetHostScenes(): string[] {
    const reset: string[] = [];
    for (const [id, scene] of this.#scenes) {
      if (!isProtocolSceneSpec(scene.spec)) continue;
      // The view stays mounted and will not resend its rectangle until it changes.
      this.#backend?.clearAtlas(id);
      this.#scenes.set(id, emptyScene(id, scene.rect, scene.z, scene.fit, scene.visible));
      reset.push(id);
    }
    return reset;
  }

  removeScene(sceneId: string): void {
    const scene = this.#scenes.get(sceneId);
    if (!scene) return;
    this.#backend?.clearAtlas(sceneId);
    this.#scenes.delete(sceneId);
  }

  /** Applies one GFSB batch frame; unknown or stale frames are rejected. */
  applyBatch(sceneId: string, generation: number, seq: number, bytes: ArrayBuffer): BatchResult {
    const scene = this.#scenes.get(sceneId);
    if (!scene) return { ok: false, applied: 0, ignored: 0, error: "unknown scene" };
    if (generation !== scene.generation) {
      return { ok: false, applied: 0, ignored: 0, error: "scene generation mismatch" };
    }
    if (seq < scene.seq) return { ok: false, applied: 0, ignored: 0, error: "stale scene sequence" };
    const decoded = decodeGfsb(bytes);
    if (!decoded.ok) {
      this.#emit({ type: "error", message: "batch frame rejected: " + decoded.error });
      return { ok: false, applied: 0, ignored: 0, error: decoded.error };
    }
    const frame = decoded.value;
    if (frame.header.sceneId !== sceneId) {
      return { ok: false, applied: 0, ignored: 0, error: "batch frame scene id mismatch" };
    }
    if (frame.header.generation !== generation) {
      return { ok: false, applied: 0, ignored: 0, error: "batch frame generation mismatch" };
    }
    const applied = this.#applyFrame(scene, frame);
    scene.seq = seq;
    scene.tick = frame.header.tick;
    scene.dirty = true;
    this.#updateStatus(scene);
    return { ok: true, applied: applied.applied, ignored: applied.ignored };
  }

  emit(sceneId: string, command: SceneCommand): void {
    const scene = this.#scenes.get(sceneId);
    if (!scene) return;
    switch (command.op) {
      case "emit": {
        if (!scene.recipe) return;
        emitBurst(scene.recipe, command.x, command.y, command.count, command.seed, command.palette);
        scene.dirty = true;
        return;
      }
      case "clear": {
        this.#clearEntities(scene);
        scene.dirty = true;
        return;
      }
      case "setQuality": {
        if (command.tier === "auto") {
          this.#pinnedTier = null;
        } else {
          this.#pinnedTier = command.tier;
          this.#setTier(command.tier);
        }
        return;
      }
      case "setVisible": {
        scene.visible = command.visible;
        return;
      }
    }
  }

  setQuality(tier: QualityTier | "auto"): void {
    if (tier === "auto") {
      this.#pinnedTier = null;
      return;
    }
    this.#pinnedTier = tier;
    this.#setTier(tier);
  }

  get hasScenes(): boolean {
    return this.#scenes.size > 0;
  }

  render(nowMs: number): void {
    this.#measure(nowMs);
    if (this.#blockedSince !== null || !this.#backend) return;
    const drawList: SceneDrawData[] = [];
    for (const scene of this.#orderedScenes()) {
      const data = this.#drawData(scene, nowMs);
      if (data) drawList.push(data);
    }
    this.#backend.draw(drawList, nowMs);
  }

  summary(sceneId: string): SceneSummary | null {
    const scene = this.#scenes.get(sceneId);
    if (!scene) return null;
    return this.#summaryOf(scene);
  }

  summaries(): SceneSummary[] {
    return this.#orderedScenes().map((scene) => this.#summaryOf(scene));
  }

  layers(): { sceneId: string; z: number }[] {
    return this.#orderedScenes().map((scene) => ({ sceneId: scene.id, z: scene.z }));
  }

  dispose(): void {
    this.#disposed = true;
    this.#canvas.removeEventListener("webglcontextlost", this.#onContextLost);
    this.#canvas.removeEventListener("webglcontextrestored", this.#onContextRestored);
    this.#backend?.dispose();
    this.#backend = null;
    this.#backendKind = null;
    this.#scenes.clear();
  }

  #replaceCanvas(): void {
    const previous = this.#canvas;
    const replacement = previous.ownerDocument.createElement("canvas");
    replacement.id = previous.id;
    replacement.className = previous.className;
    replacement.style.cssText = previous.style.cssText;
    previous.removeEventListener("webglcontextlost", this.#onContextLost);
    previous.removeEventListener("webglcontextrestored", this.#onContextRestored);
    previous.replaceWith(replacement);
    replacement.addEventListener("webglcontextlost", this.#onContextLost);
    replacement.addEventListener("webglcontextrestored", this.#onContextRestored);
    this.#canvas = replacement;
  }

  #emit(event: SceneEvent): void {
    this.#options.onEvent?.(event);
  }

  #orderedScenes(): SceneRuntime[] {
    return [...this.#scenes.values()].sort((left, right) =>
      left.z === right.z ? (left.id < right.id ? -1 : left.id > right.id ? 1 : 0) : left.z - right.z,
    );
  }

  #resolution(): number {
    const tier = QUALITY_TIERS[this.#tier];
    return Math.min(this.#viewport.dpr, tier.maxDpr);
  }

  #applyViewport(): void {
    const resolution = this.#resolution();
    this.#backend?.resize(this.#viewport.width, this.#viewport.height, resolution);
    for (const scene of this.#scenes.values()) scene.dirty = true;
  }

  async #createBackend(kind: SceneBackendKind): Promise<SceneBackend | null> {
    if (kind === "raw-webgl2") return new RawWebglBackend();
    if (kind === "canvas2d") return new Canvas2dBackend();
    const base = this.#options.baseUrl ?? document.baseURI;
    try {
      const url = this.#options.pixiBackendUrl ?? new URL("pixi.backend.js", base).href;
      const module = (await import(/* @vite-ignore */ url)) as {
        createPixiBackend?: () => Promise<SceneBackend>;
      };
      if (typeof module.createPixiBackend !== "function") return null;
      return await module.createPixiBackend();
    } catch {
      return null;
    }
  }

  #measure(nowMs: number): void {
    const delta = nowMs - this.#lastFrameMs;
    this.#lastFrameMs = nowMs;
    if (delta > 0 && delta <= 100) {
      this.#ema = this.#ema === 0 ? delta : this.#ema * 0.9 + delta * 0.1;
    }
    if (this.#windowStart === 0) {
      this.#windowStart = nowMs;
      this.#fastSince = nowMs;
      return;
    }
    if (nowMs - this.#windowStart < 2000) return;
    this.#windowStart = nowMs;
    if (this.#pinnedTier) return;
    if (this.#ema > 8) {
      this.#slowWindows += 1;
      this.#fastSince = 0;
      if (this.#slowWindows >= 2) {
        this.#slowWindows = 0;
        this.#downgrade();
      }
      return;
    }
    this.#slowWindows = 0;
    if (this.#ema < 4) {
      if (this.#fastSince === 0) this.#fastSince = nowMs;
      if (nowMs - this.#fastSince >= 20000) {
        this.#fastSince = nowMs;
        this.#upgrade();
      }
      return;
    }
    this.#fastSince = 0;
  }

  #downgrade(): void {
    const index = TIER_ORDER.indexOf(this.#tier);
    if (index < 0 || index >= TIER_ORDER.length - 1) return;
    this.#setTier(TIER_ORDER[index + 1]!);
  }

  #upgrade(): void {
    const index = TIER_ORDER.indexOf(this.#tier);
    if (index <= 0) return;
    this.#setTier(TIER_ORDER[index - 1]!);
  }

  #setTier(tier: QualityTier): void {
    if (this.#tier === tier) return;
    this.#tier = tier;
    for (const scene of this.#scenes.values()) scene.dirty = true;
    this.#applyViewport();
    this.#emit({ type: "tier", tier });
  }

  #ensureSlots(scene: SceneRuntime, needed: number): void {
    if (needed <= scene.slotsAllocated) return;
    let size = Math.max(64, scene.slotsAllocated);
    while (size < needed) size *= 2;
    // Display capacity limits drawing. Excess IDs still participate in updates and swap removal.
    const limit = Math.min(size, LIMITS.protocolCapacity);
    const copy = (source: Float32Array, next: Float32Array): void => {
      next.set(source.subarray(0, scene.slotsAllocated));
    };
    const ids = new Uint32Array(limit);
    ids.set(scene.ids.subarray(0, scene.slotsAllocated));
    const xs = new Float32Array(limit);
    copy(scene.xs, xs);
    const ys = new Float32Array(limit);
    copy(scene.ys, ys);
    const scales = new Float32Array(limit);
    copy(scene.scales, scales);
    const rotations = new Float32Array(limit);
    copy(scene.rotations, rotations);
    const colors = new Uint32Array(limit);
    colors.set(scene.colors.subarray(0, scene.slotsAllocated));
    const frames = new Uint16Array(limit);
    frames.set(scene.frames.subarray(0, scene.slotsAllocated));
    const depths = new Float32Array(limit);
    copy(scene.depths, depths);
    const flags = new Uint8Array(limit);
    flags.set(scene.flags.subarray(0, scene.slotsAllocated));
    const slots = new Int32Array(limit);
    slots.set(scene.slots.subarray(0, scene.liveCount));
    const freeSlots = new Int32Array(limit);
    freeSlots.set(scene.freeSlots.subarray(0, scene.freeTop));
    scene.ids = ids;
    scene.xs = xs;
    scene.ys = ys;
    scene.scales = scales;
    scene.rotations = rotations;
    scene.colors = colors;
    scene.frames = frames;
    scene.depths = depths;
    scene.flags = flags;
    scene.slots = slots;
    scene.freeSlots = freeSlots;
    scene.slotsAllocated = limit;
  }

  #allocateSlot(scene: SceneRuntime): number {
    if (scene.freeTop > 0) {
      scene.freeTop -= 1;
      return scene.freeSlots[scene.freeTop]!;
    }
    this.#ensureSlots(scene, scene.nextSlot + 1);
    const slot = scene.nextSlot;
    scene.nextSlot += 1;
    return slot;
  }

  #releaseEntity(scene: SceneRuntime, listIndex: number): void {
    const slot = scene.slots[listIndex]!;
    const id = scene.ids[slot]!;
    const last = scene.liveCount - 1;
    const movedSlot = scene.slots[last]!;
    scene.slots[listIndex] = movedSlot;
    scene.slots[last] = slot;
    scene.slotOf.set(scene.ids[movedSlot]!, listIndex);
    scene.liveCount = last;
    scene.slotOf.delete(id);
    scene.freeSlots[scene.freeTop] = slot;
    scene.freeTop += 1;
  }

  #clearEntities(scene: SceneRuntime): void {
    scene.liveCount = 0;
    scene.nextSlot = 0;
    scene.slotOf.clear();
    scene.freeTop = 0;
  }

  #applyFrame(scene: SceneRuntime, frame: GfsbFrame): { applied: number; ignored: number } {
    let applied = 0;
    let ignored = 0;
    if (frame.fullSnapshot) this.#clearEntities(scene);
    for (const op of frame.ops) {
      if (op.code === OP_CLEAR) {
        this.#clearEntities(scene);
        applied += 1;
        continue;
      }
      if (op.code === OP_REMOVE) {
        for (const id of op.ids) {
          const listIndex = scene.slotOf.get(id);
          if (listIndex === undefined) {
            ignored += 1;
            continue;
          }
          this.#releaseEntity(scene, listIndex);
          applied += 1;
        }
        continue;
      }
      if (op.code === OP_UPDATE) {
        for (const patch of op.entities) {
          const listIndex = scene.slotOf.get(patch.id);
          if (listIndex === undefined) {
            ignored += 1;
            continue;
          }
          const slot = scene.slots[listIndex]!;
          if (patch.hasX) scene.xs[slot] = patch.x;
          if (patch.hasY) scene.ys[slot] = patch.y;
          if (patch.hasScale) scene.scales[slot] = patch.scale;
          if (patch.hasRotation) scene.rotations[slot] = patch.rotation;
          if (patch.hasRgba) {
            scene.colors[slot] =
              (patch.red | (patch.green << 8) | (patch.blue << 16) | (patch.alpha << 24)) >>> 0;
          }
          if (patch.hasFrame) scene.frames[slot] = patch.frame;
          if (patch.hasDepth) scene.depths[slot] = patch.depth;
          applied += 1;
        }
        continue;
      }
      if (op.code === OP_UPSERT) {
        for (const patch of op.entities) {
          let listIndex = scene.slotOf.get(patch.id);
          if (listIndex === undefined) {
            if (scene.liveCount >= LIMITS.protocolCapacity) {
              ignored += 1;
              continue;
            }
            const slot = this.#allocateSlot(scene);
            listIndex = scene.liveCount;
            scene.slotOf.set(patch.id, listIndex);
            scene.ids[slot] = patch.id;
            scene.slots[listIndex] = slot;
            scene.liveCount += 1;
            scene.xs[slot] = 0;
            scene.ys[slot] = 0;
            scene.scales[slot] = 1;
            scene.rotations[slot] = 0;
            scene.colors[slot] = 0xffffffff;
            scene.frames[slot] = 0;
            scene.depths[slot] = 0;
          }
          const slot = scene.slots[listIndex]!;
          if (patch.hasX) scene.xs[slot] = patch.x;
          if (patch.hasY) scene.ys[slot] = patch.y;
          if (patch.hasScale) scene.scales[slot] = patch.scale;
          if (patch.hasRotation) scene.rotations[slot] = patch.rotation;
          if (patch.hasRgba) {
            scene.colors[slot] = (patch.red | (patch.green << 8) | (patch.blue << 16) | (patch.alpha << 24)) >>> 0;
          }
          if (patch.hasFrame) scene.frames[slot] = patch.frame;
          if (patch.hasDepth) scene.depths[slot] = patch.depth;
          scene.flags[slot] = (op.flags & FLAG_VISIBLE_DEFAULT) !== 0 ? 1 : 1;
          applied += 1;
        }
      }
    }
    return { applied, ignored };
  }

  #ensureBuffer(scene: SceneRuntime, needed: number): void {
    if (scene.buffer.capacity >= needed) return;
    const capacity = Math.max(64, Math.min(needed, Math.max(scene.capacity, 64)));
    const bytes = new ArrayBuffer(capacity * INSTANCE_SLOTS * 4);
    scene.buffer = {
      bytes,
      floats: new Float32Array(bytes),
      words: new Uint32Array(bytes),
      capacity,
    };
  }

  #maxInstances(scene: SceneRuntime): number {
    const tier = QUALITY_TIERS[this.#tier];
    const limit = Math.floor(scene.capacity * tier.ratio);
    const backendLimit = this.#backend?.maxInstances ?? Number.POSITIVE_INFINITY;
    return Math.max(0, Math.min(limit, backendLimit));
  }

  #drawData(scene: SceneRuntime, nowMs: number): SceneDrawData | null {
    const spec = scene.visual;
    const bounds = spec.bounds ?? { width: 1920, height: 1080 };
    const sprite = spec.sprite ?? { shape: "rect" as const, width: 16, height: 16, color: "#ffffff" };
    const transform = this.#transform(scene, bounds);
    const limit = this.#maxInstances(scene);

    let count: number;
    if (scene.recipe) {
      const tier = QUALITY_TIERS[this.#tier];
      const interval = 1000 / tier.recipeHz;
      if (scene.dirty || nowMs - scene.recipe.lastMs >= interval) {
        count = stepRecipe(scene.recipe, nowMs);
        this.#ensureBuffer(scene, Math.max(1, count));
        scene.buffer.floats.set(scene.recipe.floats.subarray(0, count * INSTANCE_SLOTS));
        scene.buffer.words.set(scene.recipe.words.subarray(0, count * INSTANCE_SLOTS));
      } else {
        count = scene.lastDrawCount;
      }
      scene.lastDrawCount = count;
      scene.dirty = false;
    } else {
      if (scene.dirty || scene.buffer.capacity === 0) {
        count = this.#packEntities(scene, limit);
      } else {
        count = scene.lastDrawCount;
      }
      scene.lastDrawCount = count;
    }

    return {
      sceneId: scene.id,
      instances: {
        bytes: scene.buffer.bytes,
        floats: scene.buffer.floats,
        words: scene.buffer.words,
        count: scene.visible ? count : 0,
      },
      rect: scene.rect,
      fit: scene.fit,
      transform,
      bounds,
      sprite: { shape: sprite.shape, width: sprite.width, height: sprite.height, color: sprite.color ?? "#ffffff" },
      atlas: scene.atlas,
      blend: spec.blend ?? "normal",
      visible: scene.visible,
    };
  }

  #packEntities(scene: SceneRuntime, limit: number): number {
    const visible = this.#visibleSlots(scene);
    const count = Math.min(visible.length, limit);
    this.#ensureBuffer(scene, Math.max(1, count));
    const floats = scene.buffer.floats;
    const words = scene.buffer.words;
    for (let index = 0; index < count; index += 1) {
      const slot = visible[index]!;
      const base = index * INSTANCE_SLOTS;
      floats[base] = scene.xs[slot]!;
      floats[base + 1] = scene.ys[slot]!;
      floats[base + 2] = scene.scales[slot]!;
      floats[base + 3] = scene.rotations[slot]!;
      words[base + 4] = scene.colors[slot]!;
      floats[base + 5] = scene.frames[slot]!;
      floats[base + 6] = scene.depths[slot]!;
      floats[base + 7] = 0;
    }
    return count;
  }

  #visibleSlots(scene: SceneRuntime): number[] {
    const out: number[] = [];
    for (let index = 0; index < scene.liveCount; index += 1) {
      const slot = scene.slots[index]!;
      if (scene.flags[slot] === 0) continue;
      out.push(slot);
    }
    return out;
  }

  #transform(scene: SceneRuntime, bounds: { width: number; height: number }): {
    offsetX: number;
    offsetY: number;
    scaleX: number;
    scaleY: number;
  } {
    const rect = scene.rect;
    if (rect.width <= 0 || rect.height <= 0) {
      return { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 };
    }
    if (scene.fit === "stretch") {
      return {
        offsetX: 0,
        offsetY: 0,
        scaleX: rect.width / bounds.width,
        scaleY: rect.height / bounds.height,
      };
    }
    const scale =
      scene.fit === "cover"
        ? Math.max(rect.width / bounds.width, rect.height / bounds.height)
        : Math.min(rect.width / bounds.width, rect.height / bounds.height);
    return {
      offsetX: (rect.width - bounds.width * scale) / 2,
      offsetY: (rect.height - bounds.height * scale) / 2,
      scaleX: scale,
      scaleY: scale,
    };
  }

  #updateStatus(scene: SceneRuntime): void {
    let status: SceneStatus = "ready";
    if (this.#blockedSince !== null && (this.#backend || this.#rebuilding)) {
      status = "context-lost";
    } else if (this.#backendKind === "canvas2d") {
      const limit = this.#backend?.maxInstances ?? 0;
      if (this.#visibleSlots(scene).length > limit) status = "unavailable";
      else status = "degraded";
    } else if (this.#backendKind === "raw-webgl2") {
      status = "degraded";
    }
    if (status !== scene.status) {
      scene.status = status;
      this.#emit({ type: "status", sceneId: scene.id, status });
    } else {
      scene.status = status;
    }
  }

  #summaryOf(scene: SceneRuntime): SceneSummary {
    if (scene.recipe) return this.#recipeSummary(scene);
    const visible = this.#visibleSlots(scene);
    const limit = this.#maxInstances(scene);
    const drawn = Math.min(visible.length, limit);
    const sorted = visible.slice(0, drawn).sort((left, right) => {
      const depth = scene.depths[left]! - scene.depths[right]!;
      if (depth !== 0) return depth;
      return scene.ids[left]! - scene.ids[right]!;
    });
    const hasher = new Fnv1a64();
    const record = new ArrayBuffer(32);
    const view = new DataView(record);
    const bytes = new Uint8Array(record);
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const slot of sorted) {
      const x = scene.xs[slot]!;
      const y = scene.ys[slot]!;
      view.setFloat32(0, x, true);
      view.setFloat32(4, y, true);
      view.setFloat32(8, scene.scales[slot]!, true);
      view.setFloat32(12, scene.rotations[slot]!, true);
      view.setUint32(16, scene.colors[slot]!, true);
      view.setUint16(20, scene.frames[slot]!, true);
      view.setUint16(22, 0, true);
      view.setFloat32(24, scene.depths[slot]!, true);
      view.setUint32(28, 0, true);
      hasher.update(bytes);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    if (sorted.length === 0) {
      minX = 0;
      minY = 0;
      maxX = 0;
      maxY = 0;
    }
    return {
      sceneId: scene.id,
      generation: scene.generation,
      tick: scene.tick,
      seq: scene.seq,
      specHash: scene.specHash,
      qualityTier: this.#tier,
      requestedCount: scene.liveCount,
      visibleCount: visible.length,
      drawnCount: drawn,
      entityHash: hasher.digest(),
      bounds: { minX, minY, maxX, maxY },
      layers: this.layers(),
      contextLosses: scene.contextLosses,
      recoveries: scene.recoveries,
      backend: this.#backendKind ?? "canvas2d",
    };
  }

  /** A recipe scene has no logic entities; its counts come from the recipe simulation. */
  #recipeSummary(scene: SceneRuntime): SceneSummary {
    const recipe = scene.recipe!;
    const count = recipe.particles.length;
    const limit = this.#maxInstances(scene);
    const drawn = Math.min(count, limit);
    const hasher = new Fnv1a64();
    const record = new ArrayBuffer(32);
    const view = new DataView(record);
    const bytes = new Uint8Array(record);
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    const floats = scene.buffer.floats;
    const words = scene.buffer.words;
    for (let index = 0; index < drawn; index += 1) {
      const base = index * INSTANCE_SLOTS;
      const x = floats[base]!;
      const y = floats[base + 1]!;
      view.setFloat32(0, x, true);
      view.setFloat32(4, y, true);
      view.setFloat32(8, floats[base + 2]!, true);
      view.setFloat32(12, floats[base + 3]!, true);
      view.setUint32(16, words[base + 4]!, true);
      view.setUint16(20, floats[base + 5]!, true);
      view.setUint16(22, 0, true);
      view.setFloat32(24, floats[base + 6]!, true);
      view.setUint32(28, 0, true);
      hasher.update(bytes);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    if (drawn === 0) {
      minX = 0;
      minY = 0;
      maxX = 0;
      maxY = 0;
    }
    return {
      sceneId: scene.id,
      generation: scene.generation,
      tick: scene.tick,
      seq: scene.seq,
      specHash: scene.specHash,
      qualityTier: this.#tier,
      requestedCount: count,
      visibleCount: count,
      drawnCount: drawn,
      entityHash: hasher.digest(),
      bounds: { minX, minY, maxX, maxY },
      layers: this.layers(),
      contextLosses: scene.contextLosses,
      recoveries: scene.recoveries,
      backend: this.#backendKind ?? "canvas2d",
    };
  }

  #onContextLost = (event: Event): void => {
    event.preventDefault();
    this.#blockedSince ??= performance.now();
    const sceneIds: string[] = [];
    for (const scene of this.#scenes.values()) {
      scene.contextLosses += 1;
      scene.status = "context-lost";
      sceneIds.push(scene.id);
    }
    this.#emit({ type: "context-lost", sceneIds });
    this.#emit({ type: "error", message: "the scene context was lost" });
  };

  #onContextRestored = (): void => {
    if (this.#rebuilding || this.#disposed) return;
    this.#rebuilding = this.#rebuild().finally(() => {
      this.#rebuilding = null;
    });
  };

  async #rebuild(): Promise<void> {
    const previous = this.#backendKind;
    const oldBackend = this.#backend;
    this.#backend = null;
    this.#backendKind = null;
    this.#replaceCanvas();
    oldBackend?.dispose();
    const kind = await this.init();
    if (this.#disposed) return;
    if (!kind) {
      this.#emit({ type: "error", message: "the scene context could not be restored" });
      return;
    }
    for (const scene of this.#scenes.values()) {
      scene.recoveries += 1;
      scene.dirty = true;
      // The CPU entity table survives context loss and includes clears and deltas after the last full frame.
      if (!scene.capacity) this.#options.onResync?.(scene.id);
    }
    this.#emit({ type: "recovered", backend: kind });
    if (previous && previous !== kind) {
      this.#emit({ type: "error", message: "the scene backend changed from " + previous + " to " + kind });
    }
  }
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
