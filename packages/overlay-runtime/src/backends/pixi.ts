import "pixi.js/unsafe-eval";
import {
  Application,
  CanvasSource,
  Container,
  ImageSource,
  Particle,
  ParticleContainer,
  Rectangle,
  Sprite,
  Texture,
} from "pixi.js";
import type { AtlasTexture, SceneBackend, SceneDrawData } from "../backend.js";
import type { SceneBackendKind } from "../protocol.js";

const PARTICLE_THRESHOLD = 10000;

interface PixiScene {
  readonly container: Container;
  readonly sprites: Sprite[];
  readonly particles: Particle[];
  particleContainer: ParticleContainer | null;
  frameTextures: Texture[];
  baseTexture: Texture | null;
}

/** The factory the shell calls after it loads this module. */
export async function createPixiBackend(): Promise<SceneBackend> {
  return new PixiBackend();
}

export class PixiBackend implements SceneBackend {
  readonly kind: SceneBackendKind = "pixi-webgl2";
  readonly maxInstances = Number.POSITIVE_INFINITY;

  #app: Application | null = null;
  #scenes = new Map<string, PixiScene>();
  #white: Texture | null = null;
  #resolution = 1;
  #cssWidth = 1920;
  #cssHeight = 1080;

  async init(canvas: HTMLCanvasElement, resolution: number): Promise<void> {
    const app = new Application();
    await app.init({
      canvas,
      preference: "webgl",
      backgroundAlpha: 0,
      antialias: false,
      autoDensity: false,
      resolution,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    app.ticker.stop();
    this.#app = app;
    this.#resolution = resolution;

    const source = new CanvasSource({ resource: createWhiteCanvas(), width: 1, height: 1 });
    this.#white = new Texture({ source });
  }

  resize(cssWidth: number, cssHeight: number, resolution: number): void {
    this.#cssWidth = cssWidth;
    this.#cssHeight = cssHeight;
    this.#resolution = resolution;
    const app = this.#app;
    if (!app) return;
    app.renderer.resize(cssWidth, cssHeight, resolution);
  }

  setAtlas(sceneId: string, atlas: AtlasTexture): void {
    const app = this.#app;
    if (!app) return;
    const scene = this.#scene(sceneId);
    const source = new ImageSource({ resource: atlas.bitmap as ImageBitmap });
    const base = new Texture({ source });
    scene.baseTexture?.destroy(true);
    for (const texture of scene.frameTextures) texture.destroy(false);
    const frames: Texture[] = [];
    const columns = atlas.columns > 0 ? atlas.columns : 1;
    for (let index = 0; index < atlas.frames; index += 1) {
      const column = index % columns;
      const row = Math.floor(index / columns);
      frames.push(
        new Texture({
          source: base.source,
          frame: new Rectangle(column * atlas.frameWidth, row * atlas.frameHeight, atlas.frameWidth, atlas.frameHeight),
        }),
      );
    }
    scene.frameTextures = frames;
    scene.baseTexture = base;
  }

  clearAtlas(sceneId: string): void {
    const scene = this.#scenes.get(sceneId);
    if (!scene) return;
    scene.baseTexture?.destroy(true);
    for (const texture of scene.frameTextures) texture.destroy(false);
    scene.frameTextures = [];
    scene.baseTexture = null;
  }

  draw(scenes: readonly SceneDrawData[], nowMs: number): void {
    const app = this.#app;
    if (!app) return;
    void nowMs;

    for (const scene of scenes) {
      const target = this.#scene(scene.sceneId);
      target.container.position.set(
        scene.rect.x + scene.transform.offsetX,
        scene.rect.y + scene.transform.offsetY,
      );
      target.container.scale.set(scene.transform.scaleX, scene.transform.scaleY);
      target.container.visible = scene.visible;
      target.container.blendMode = scene.blend === "add" ? "add" : "normal";
      this.#drawScene(target, scene);
    }

    app.renderer.render(app.stage);
  }

  dispose(): void {
    for (const scene of this.#scenes.values()) {
      scene.container.destroy({ children: true });
      scene.baseTexture?.destroy(true);
      for (const texture of scene.frameTextures) texture.destroy(false);
    }
    this.#scenes.clear();
    this.#white?.destroy(true);
    this.#white = null;
    const app = this.#app;
    if (app) {
      app.destroy(false, { children: true });
    }
    this.#app = null;
  }

  #scene(sceneId: string): PixiScene {
    const existing = this.#scenes.get(sceneId);
    if (existing) return existing;
    const container = new Container();
    this.#app?.stage.addChild(container);
    const scene: PixiScene = {
      container,
      sprites: [],
      particles: [],
      particleContainer: null,
      frameTextures: [],
      baseTexture: null,
    };
    this.#scenes.set(sceneId, scene);
    return scene;
  }

  #drawScene(target: PixiScene, data: SceneDrawData): void {
    const useParticles = data.instances.count > PARTICLE_THRESHOLD && target.frameTextures.length === 0;
    if (useParticles) {
      if (!target.particleContainer) {
        const white = this.#white;
        if (!white) return;
        const container = new ParticleContainer({
          dynamicProperties: { position: true, rotation: true, color: true, scale: true },
        });
        container.texture = white;
        target.container.addChild(container);
        target.particleContainer = container;
      }
      const container = target.particleContainer;
      while (target.particles.length < data.instances.count) {
        const particle = new Particle({ texture: this.#white!, anchorX: 0.5, anchorY: 0.5 });
        target.particles.push(particle);
        container.addParticle(particle);
      }
      while (target.particles.length > data.instances.count) {
        const particle = target.particles.pop();
        if (particle) container.removeParticle(particle);
      }
      const floats = data.instances.floats;
      for (let index = 0; index < data.instances.count; index += 1) {
        const base = index * 8;
        const particle = target.particles[index]!;
        particle.x = floats[base]!;
        particle.y = floats[base + 1]!;
        const scale = floats[base + 2]!;
        particle.rotation = floats[base + 3]!;
        particle.scaleX = data.sprite.width * scale;
        particle.scaleY = data.sprite.height * scale;
        const color = data.instances.words[base + 4]!;
        particle.tint = ((color & 0xff) << 16) | (color & 0xff00) | ((color >>> 16) & 0xff);
        particle.alpha = ((color >>> 24) & 0xff) / 255;
      }
      return;
    }

    if (target.particleContainer) {
      target.particleContainer.removeParticles();
      target.particles.length = 0;
      target.particleContainer = null;
    }
    while (target.sprites.length < data.instances.count) {
      const sprite = new Sprite();
      sprite.anchor.set(0.5);
      target.container.addChild(sprite);
      target.sprites.push(sprite);
    }
    while (target.sprites.length > data.instances.count) {
      const sprite = target.sprites.pop();
      if (sprite) target.container.removeChild(sprite);
    }
    const floats = data.instances.floats;
    const frames = target.frameTextures;
    for (let index = 0; index < data.instances.count; index += 1) {
      const base = index * 8;
      const sprite = target.sprites[index]!;
      const frame = floats[base + 5]!;
      if (frames.length > 0) {
        const texture = frames[Math.min(Math.max(Math.floor(frame), 0), frames.length - 1)]!;
        if (sprite.texture !== texture) sprite.texture = texture;
        sprite.scale.set(floats[base + 2]!);
      } else {
        const white = this.#white;
        if (white && sprite.texture !== white) sprite.texture = white;
        sprite.scale.set(data.sprite.width * floats[base + 2]!, data.sprite.height * floats[base + 2]!);
      }
      sprite.x = floats[base]!;
      sprite.y = floats[base + 1]!;
      sprite.rotation = floats[base + 3]!;
      const color = data.instances.words[base + 4]!;
      sprite.tint = ((color & 0xff) << 16) | (color & 0xff00) | ((color >>> 16) & 0xff);
      sprite.alpha = ((color >>> 24) & 0xff) / 255;
    }
  }
}

function createWhiteCanvas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 1, 1);
  }
  return canvas;
}
