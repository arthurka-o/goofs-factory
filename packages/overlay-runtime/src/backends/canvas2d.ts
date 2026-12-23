import type { AtlasTexture, SceneBackend, SceneDrawData } from "../backend.js";
import type { SceneBackendKind } from "../protocol.js";

const MAX_INSTANCES = 2000;

export class Canvas2dBackend implements SceneBackend {
  readonly kind: SceneBackendKind = "canvas2d";
  readonly maxInstances = MAX_INSTANCES;

  #ctx: CanvasRenderingContext2D | null = null;
  #resolution = 1;
  #atlas = new Map<string, AtlasTexture>();

  async init(canvas: HTMLCanvasElement, resolution: number): Promise<void> {
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) throw new Error("the 2d canvas context is not available");
    this.#ctx = ctx;
    this.#resolution = resolution;
  }

  resize(cssWidth: number, cssHeight: number, resolution: number): void {
    const ctx = this.#ctx;
    if (!ctx) return;
    this.#resolution = resolution;
    const width = Math.max(1, Math.round(cssWidth * resolution));
    const height = Math.max(1, Math.round(cssHeight * resolution));
    if (ctx.canvas.width !== width) ctx.canvas.width = width;
    if (ctx.canvas.height !== height) ctx.canvas.height = height;
  }

  setAtlas(sceneId: string, atlas: AtlasTexture): void {
    this.#atlas.set(sceneId, atlas);
  }

  clearAtlas(sceneId: string): void {
    this.#atlas.delete(sceneId);
  }

  draw(scenes: readonly SceneDrawData[], nowMs: number): void {
    const ctx = this.#ctx;
    if (!ctx) return;
    void nowMs;
    const resolution = this.#resolution;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(resolution, 0, 0, resolution, 0, 0);

    for (const scene of scenes) {
      if (!scene.visible || scene.instances.count === 0) continue;
      const atlas = this.#atlas.get(scene.sceneId);
      ctx.save();
      ctx.translate(scene.rect.x + scene.transform.offsetX, scene.rect.y + scene.transform.offsetY);
      ctx.scale(scene.transform.scaleX, scene.transform.scaleY);
      const limit = Math.min(scene.instances.count, MAX_INSTANCES);
      for (let index = 0; index < limit; index += 1) {
        const base = index * 8;
        const floats = scene.instances.floats;
        const words = scene.instances.words;
        const x = floats[base]!;
        const y = floats[base + 1]!;
        const scale = floats[base + 2]!;
        const rotation = floats[base + 3]!;
        const color = words[base + 4]!;
        const frame = floats[base + 5]!;
        const red = color & 0xff;
        const green = (color >>> 8) & 0xff;
        const blue = (color >>> 16) & 0xff;
        const alpha = (color >>> 24) & 0xff;
        const width = scene.sprite.width * scale;
        const height = scene.sprite.height * scale;
        ctx.save();
        ctx.translate(x, y);
        if (rotation !== 0) ctx.rotate(rotation);
        ctx.globalAlpha = alpha / 255;
        if (atlas) {
          const columns = atlas.columns > 0 ? atlas.columns : 1;
          const column = frame % columns;
          const row = Math.floor(frame / columns);
          ctx.drawImage(
            atlas.bitmap as CanvasImageSource,
            column * atlas.frameWidth,
            row * atlas.frameHeight,
            atlas.frameWidth,
            atlas.frameHeight,
            -width / 2,
            -height / 2,
            width,
            height,
          );
        } else {
          ctx.fillStyle = "rgb(" + red + "," + green + "," + blue + ")";
          if (scene.sprite.shape === "rect") {
            ctx.fillRect(-width / 2, -height / 2, width, height);
          } else {
            ctx.beginPath();
            ctx.arc(0, 0, Math.min(width, height) / 2, 0, Math.PI * 2);
            if (scene.sprite.shape === "ring") {
              ctx.lineWidth = Math.max(1, Math.min(width, height) / 6);
              ctx.strokeStyle = ctx.fillStyle;
              ctx.stroke();
            } else {
              ctx.fill();
            }
          }
        }
        ctx.restore();
      }
      ctx.restore();
    }
  }

  dispose(): void {
    this.#ctx = null;
    this.#atlas.clear();
  }
}
