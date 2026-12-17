import type { GoofContext, JsonObject, SceneDrawRequest } from "@goofs/goof-sdk";

import type { Unit, UnitKind } from "./state";
import { ARENA_SIZE } from "./units";

export const GFSB_MAGIC = 0x42465347;
export const GFSB_VERSION = 1;
export const GFSB_FRAME_BATCH = 1;
export const GFSB_HEADER_BYTES = 64;
export const GFSB_OP_HEADER_BYTES = 8;
export const FLAG_FULL_SNAPSHOT = 1;
export const OP_UPSERT = 1;
export const OP_REMOVE = 3;
export const OP_CLEAR = 4;
export const COLUMN_X = 1;
export const COLUMN_Y = 2;
export const COLUMN_RGBA = 16;
export const COLUMN_DEPTH = 64;
export const BATCH_COLUMNS = COLUMN_X | COLUMN_Y | COLUMN_RGBA | COLUMN_DEPTH;
export const SCENE_WIDTH = 1920;
export const SCENE_HEIGHT = 1080;

const ROW_BYTES = 16;

const KIND_COLORS: Record<UnitKind, readonly number[]> = {
  rock: [143, 154, 168],
  paper: [242, 207, 118],
  scissors: [162, 188, 255],
};

export type BatchEntity = {
  id: number;
  x: number;
  y: number;
  red: number;
  green: number;
  blue: number;
  alpha: number;
  depth: number;
};

/** Maps one unit onto the scene canvas. */
export function entityFor(unit: Unit): BatchEntity {
  const color = KIND_COLORS[unit.kind];
  return {
    id: unit.entity,
    x: (unit.x / ARENA_SIZE) * SCENE_WIDTH,
    y: (unit.y / ARENA_SIZE) * SCENE_HEIGHT,
    red: color[0] ?? 255,
    green: color[1] ?? 255,
    blue: color[2] ?? 255,
    alpha: 255,
    depth: unit.y,
  };
}

/** A stable sixty four character digest the host records with the scene spec. */
export function sceneFingerprint(seed: string): string {
  let hash = 2166136261;
  let out = "";
  for (let round = 0; round < 8; round += 1) {
    for (let index = 0; index < seed.length; index += 1) {
      hash = Math.imul(hash ^ seed.charCodeAt(index), 16777619) >>> 0;
    }
    out += (hash >>> 0).toString(16).padStart(8, "0");
  }
  return out;
}

/** The scene spec the host validates: id, fingerprint, capacity, tiers and initial commands. */
export type HostSceneSpec = {
  sceneId: string;
  fingerprint: string;
  capacity: number;
  qualityTiers: string[];
  initial: unknown[];
};

export function sceneSpec(sceneId: string, seed: string): HostSceneSpec {
  return {
    sceneId,
    fingerprint: sceneFingerprint(sceneId + ":" + seed),
    capacity: 4096,
    qualityTiers: ["high", "medium", "low"],
    initial: [],
  };
}

/** The host checks the spec against its own contract, not against the SDK preview type. */
export function drawRequest(spec: HostSceneSpec): SceneDrawRequest {
  return {
    sceneId: spec.sceneId,
    spec: spec as unknown as SceneDrawRequest["spec"],
    generation: 1,
  };
}

/** The host takes the binary batch beside the spec; the SDK names only draw and emit. */
export type SceneBatchBinding = {
  batch(sceneId: string, bytes: Uint8Array): Promise<unknown>;
};

export function sceneBatch<S extends JsonObject, C extends JsonObject>(
  ctx: GoofContext<S, C>,
): SceneBatchBinding {
  return ctx.scene as unknown as SceneBatchBinding;
}

function writeHeader(
  view: DataView,
  bytes: Uint8Array,
  sceneId: string,
  generation: number,
  seq: number,
  tick: number,
  flags: number,
  opCount: number,
  payload: number,
): void {
  view.setUint32(0, GFSB_MAGIC, true);
  view.setUint8(4, GFSB_VERSION);
  view.setUint8(5, GFSB_FRAME_BATCH);
  view.setUint16(6, flags, true);
  for (let index = 0; index < 32; index += 1) {
    bytes[8 + index] = index < sceneId.length ? sceneId.charCodeAt(index) : 0;
  }
  view.setUint32(40, generation, true);
  view.setUint32(44, seq, true);
  view.setUint32(48, tick, true);
  view.setUint8(52, opCount);
  view.setUint8(53, BATCH_COLUMNS);
  view.setUint16(54, 0, true);
  view.setUint32(56, payload, true);
  view.setUint32(60, 0, true);
}

function writeEntities(view: DataView, offset: number, code: number, entities: readonly BatchEntity[]): number {
  view.setUint8(offset, code);
  view.setUint8(offset + 1, 0);
  view.setUint16(offset + 2, entities.length, true);
  view.setUint32(offset + 4, 0, true);
  let cursor = offset + GFSB_OP_HEADER_BYTES;
  for (const entity of entities) {
    view.setUint32(cursor, entity.id, true);
    cursor += 4;
  }
  for (const entity of entities) {
    view.setFloat32(cursor, entity.x, true);
    cursor += 4;
    view.setFloat32(cursor, entity.y, true);
    cursor += 4;
    view.setUint8(cursor, entity.red);
    view.setUint8(cursor + 1, entity.green);
    view.setUint8(cursor + 2, entity.blue);
    view.setUint8(cursor + 3, entity.alpha);
    cursor += 4;
    view.setFloat32(cursor, entity.depth, true);
    cursor += 4;
  }
  return cursor;
}

function writeIds(view: DataView, offset: number, ids: readonly number[]): number {
  view.setUint8(offset, OP_REMOVE);
  view.setUint8(offset + 1, 0);
  view.setUint16(offset + 2, ids.length, true);
  view.setUint32(offset + 4, 0, true);
  let cursor = offset + GFSB_OP_HEADER_BYTES;
  for (const id of ids) {
    view.setUint32(cursor, id, true);
    cursor += 4;
  }
  return cursor;
}

/**
 * Encodes one self contained GFSB frame: a full snapshot upsert of every living unit, or a clear
 * when none are left. A reconnect or context loss can replay the latest frame and rebuild state.
 */
export function encodeBatch(
  sceneId: string,
  generation: number,
  seq: number,
  tick: number,
  entities: readonly BatchEntity[],
  _removals: readonly number[],
): Uint8Array {
  if (entities.length === 0) {
    const payload = GFSB_OP_HEADER_BYTES;
    const buffer = new ArrayBuffer(GFSB_HEADER_BYTES + payload);
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    writeHeader(view, bytes, sceneId, generation, seq, tick, 0, 1, payload);
    view.setUint8(GFSB_HEADER_BYTES, OP_CLEAR);
    view.setUint8(GFSB_HEADER_BYTES + 1, 0);
    view.setUint16(GFSB_HEADER_BYTES + 2, 0, true);
    view.setUint32(GFSB_HEADER_BYTES + 4, 0, true);
    return bytes;
  }
  const payload = GFSB_OP_HEADER_BYTES + entities.length * 4 + entities.length * ROW_BYTES;
  const buffer = new ArrayBuffer(GFSB_HEADER_BYTES + payload);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  writeHeader(view, bytes, sceneId, generation, seq, tick, FLAG_FULL_SNAPSHOT, 1, payload);
  writeEntities(view, GFSB_HEADER_BYTES, OP_UPSERT, entities);
  return bytes;
}
