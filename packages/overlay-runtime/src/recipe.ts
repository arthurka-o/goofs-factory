import type { SceneRecipeSpec, VisualSceneSpec } from "./protocol.js";
import { INSTANCE_SLOTS } from "./backend.js";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  rotation: number;
  spin: number;
  color: number;
  depth: number;
}

export interface RecipeSim {
  readonly recipe: SceneRecipeSpec;
  readonly width: number;
  readonly height: number;
  readonly maxActive: number;
  readonly particles: Particle[];
  floats: Float32Array;
  words: Uint32Array;
  capacity: number;
  random: () => number;
  emitCarry: number;
  lastMs: number;
  started: boolean;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEFAULT_PALETTE = ["#f2cf76", "#f17471", "#6bd586", "#7698fd", "#a2bcff", "#fafafa"];

function parseColour(colour: string): number {
  const value = colour.trim();
  if (value.startsWith("#")) {
    const hex = value.slice(1);
    if (hex.length === 6) {
      const parsed = Number.parseInt(hex, 16);
      if (Number.isFinite(parsed)) return 0xff000000 | parsed;
    }
    if (hex.length === 3) {
      const r = Number.parseInt(hex[0] ?? "0", 16) * 17;
      const g = Number.parseInt(hex[1] ?? "0", 16) * 17;
      const b = Number.parseInt(hex[2] ?? "0", 16) * 17;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return 0xff000000 | (r << 16) | (g << 8) | b;
      }
    }
  }
  return 0xffffffff;
}

function paletteOf(recipe: SceneRecipeSpec, fallback: readonly string[]): number[] {
  const source = recipe.colorPalette && recipe.colorPalette.length > 0 ? recipe.colorPalette : fallback;
  const out: number[] = [];
  for (const colour of source) out.push(parseColour(colour));
  return out;
}

export function createRecipeSim(spec: VisualSceneSpec): RecipeSim {
  const recipe = spec.recipe ?? { preset: "confetti" };
  const bounds = spec.bounds ?? { width: 1920, height: 1080 };
  const maxActive = Math.min(recipe.maxActive ?? 512, 20000);
  const bytes = new ArrayBuffer(maxActive * INSTANCE_SLOTS * 4);
  return {
    recipe,
    width: bounds.width,
    height: bounds.height,
    maxActive,
    particles: [],
    floats: new Float32Array(bytes),
    words: new Uint32Array(bytes),
    capacity: maxActive,
    random: mulberry32(spec.seed ?? 1),
    emitCarry: 0,
    lastMs: 0,
    started: false,
  };
}

function emitterPoint(sim: RecipeSim, out: { x: number; y: number }): void {
  const emitter = sim.recipe.emitter;
  const random = sim.random;
  if (!emitter || emitter.shape === "fullscreen") {
    out.x = random() * sim.width;
    out.y = random() * sim.height;
    return;
  }
  if (emitter.shape === "point") {
    out.x = emitter.x ?? sim.width / 2;
    out.y = emitter.y ?? sim.height / 2;
    return;
  }
  if (emitter.shape === "rect") {
    out.x = (emitter.x ?? 0) + random() * (emitter.w ?? sim.width);
    out.y = (emitter.y ?? 0) + random() * (emitter.h ?? sim.height);
    return;
  }
  const radius = emitter.r ?? Math.min(sim.width, sim.height) / 4;
  const angle = random() * Math.PI * 2;
  const distance = Math.sqrt(random()) * radius;
  out.x = (emitter.x ?? sim.width / 2) + Math.cos(angle) * distance;
  out.y = (emitter.y ?? sim.height / 2) + Math.sin(angle) * distance;
}

function spawnParticle(sim: RecipeSim, x: number, y: number): Particle {
  const recipe = sim.recipe;
  const random = sim.random;
  const lifeRange = recipe.lifeMs ?? [1200, 3200];
  const speedRange = recipe.speed ?? [40, 160];
  const sizeRange = recipe.size ?? [4, 10];
  const spinRange = recipe.spin ?? [-3, 3];
  const palette = paletteOf(recipe, DEFAULT_PALETTE);
  const life = lifeRange[0] + random() * (lifeRange[1] - lifeRange[0]);
  const speed = speedRange[0] + random() * (speedRange[1] - speedRange[0]);
  const angle = random() * Math.PI * 2;
  const size = sizeRange[0] + random() * (sizeRange[1] - sizeRange[0]);
  const color = palette[Math.floor(random() * palette.length) % palette.length] ?? 0xffffffff;
  return {
    x,
    y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    life,
    maxLife: life,
    size,
    rotation: random() * Math.PI * 2,
    spin: spinRange[0] + random() * (spinRange[1] - spinRange[0]),
    color,
    depth: random(),
  };
}

function presetDirection(recipe: SceneRecipeSpec, particle: Particle): void {
  switch (recipe.preset) {
    case "confetti":
      particle.vy = Math.abs(particle.vy) * 0.2 + 40;
      particle.vx = particle.vx * 0.6;
      break;
    case "snow":
      particle.vy = Math.abs(particle.vy) * 0.1 + 20;
      particle.vx = Math.sin(particle.life / 400) * 18;
      break;
    case "rain":
      particle.vy = Math.abs(particle.vy) * 0.2 + 320;
      particle.vx = 0;
      break;
    case "fireflies":
      particle.vx = Math.sin(particle.life / 300) * 24;
      particle.vy = Math.cos(particle.life / 420) * 18;
      break;
    case "starfield":
      particle.vx = 0;
      particle.vy = 0;
      break;
    case "burst":
      break;
  }
}

/** Emits a one shot burst of particles at a point; used by the emit scene command. */
export function emitBurst(sim: RecipeSim, x: number, y: number, count: number, seed: number, palette?: readonly string[]): void {
  const random = mulberry32(seed);
  const colours = palette && palette.length > 0 ? palette.map(parseColour) : paletteOf(sim.recipe, DEFAULT_PALETTE);
  for (let index = 0; index < count; index += 1) {
    if (sim.particles.length >= sim.maxActive) break;
    const particle = spawnParticle(sim, x, y);
    const angle = (index / Math.max(1, count)) * Math.PI * 2 + random() * 0.4;
    const speed = 120 + random() * 260;
    particle.vx = Math.cos(angle) * speed;
    particle.vy = Math.sin(angle) * speed;
    particle.color = colours[index % colours.length] ?? particle.color;
    particle.depth = index / Math.max(1, count);
    sim.particles.push(particle);
  }
}

/** Advances the recipe from the injected render timestamp; returns the instance count. */
export function stepRecipe(sim: RecipeSim, nowMs: number): number {
  const recipe = sim.recipe;
  const point = { x: 0, y: 0 };
  const emitRate = recipe.emitRate ?? 0;
  if (!sim.started) {
    sim.started = true;
    sim.lastMs = nowMs;
    return 0;
  }
  const delta = Math.min(Math.max(nowMs - sim.lastMs, 0), 100);
  sim.lastMs = nowMs;

  if (emitRate > 0) {
    sim.emitCarry += (emitRate * delta) / 1000;
    while (sim.emitCarry >= 1) {
      sim.emitCarry -= 1;
      if (sim.particles.length < sim.maxActive) {
        emitterPoint(sim, point);
        const particle = spawnParticle(sim, point.x, point.y);
        presetDirection(recipe, particle);
        sim.particles.push(particle);
      }
    }
  }

  const gravity = recipe.gravity ?? [0, 0];
  const drag = recipe.drag ?? 0;
  const alphaRange = recipe.alpha ?? [0.6, 1];
  const scale = delta / 1000;
  let write = 0;
  const floats = sim.floats;
  const words = sim.words;

  for (let index = sim.particles.length - 1; index >= 0; index -= 1) {
    const particle = sim.particles[index]!;
    particle.life -= delta;
    if (particle.life <= 0) {
      sim.particles.splice(index, 1);
      continue;
    }
    particle.vy += (gravity[0] + gravity[1]) * 0.5 * scale;
    particle.vx += (gravity[0] - gravity[1]) * 0.5 * scale;
    if (drag > 0) {
      const factor = Math.max(0, 1 - drag * scale);
      particle.vx *= factor;
      particle.vy *= factor;
    }
    particle.x += particle.vx * scale;
    particle.y += particle.vy * scale;
    particle.rotation += particle.spin * scale;

    if (write >= sim.capacity) continue;
    const remaining = particle.life / particle.maxLife;
    const alpha = alphaRange[0] + (alphaRange[1] - alphaRange[0]) * Math.min(1, Math.max(0, remaining));
    const base = write * INSTANCE_SLOTS;
    floats[base] = particle.x;
    floats[base + 1] = particle.y;
    floats[base + 2] = particle.size;
    floats[base + 3] = particle.rotation;
    words[base + 4] = (particle.color & 0x00ffffff) | ((Math.round(alpha * 255) & 0xff) << 24);
    floats[base + 5] = 0;
    floats[base + 6] = particle.depth;
    floats[base + 7] = 0;
    write += 1;
  }

  return write;
}
