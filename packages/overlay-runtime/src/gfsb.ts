import { fail, ok, type Valid } from "./validate.js";
import { LIMITS } from "./protocol.js";

export const GFSB_MAGIC = 0x42465347;
export const GFSB_VERSION = 1;
export const GFSB_FRAME_BATCH = 1;
export const GFSB_HEADER_BYTES = 64;
export const GFSB_OP_HEADER_BYTES = 8;

export const FLAG_FULL_SNAPSHOT = 1 << 0;
export const FLAG_ADDITIVE = 1 << 0;
export const FLAG_VISIBLE_DEFAULT = 1 << 1;

export const OP_UPSERT = 1;
export const OP_UPDATE = 2;
export const OP_REMOVE = 3;
export const OP_CLEAR = 4;

export const COLUMN_X = 1 << 0;
export const COLUMN_Y = 1 << 1;
export const COLUMN_SCALE = 1 << 2;
export const COLUMN_ROTATION = 1 << 3;
export const COLUMN_RGBA = 1 << 4;
export const COLUMN_FRAME = 1 << 5;
export const COLUMN_DEPTH = 1 << 6;
export const COLUMN_MASK_ALL = COLUMN_X | COLUMN_Y | COLUMN_SCALE | COLUMN_ROTATION | COLUMN_RGBA | COLUMN_FRAME | COLUMN_DEPTH;

export interface GfsbHeader {
  readonly version: number;
  readonly frameType: number;
  readonly flags: number;
  readonly sceneId: string;
  readonly generation: number;
  readonly seq: number;
  readonly tick: number;
  readonly opCount: number;
  readonly columnMask: number;
  readonly payloadBytes: number;
}

export interface GfsbEntityPatch {
  readonly id: number;
  readonly hasX: boolean;
  readonly hasY: boolean;
  readonly hasScale: boolean;
  readonly hasRotation: boolean;
  readonly hasRgba: boolean;
  readonly hasFrame: boolean;
  readonly hasDepth: boolean;
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly rotation: number;
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha: number;
  readonly frame: number;
  readonly depth: number;
}

export interface GfsbOp {
  readonly code: number;
  readonly flags: number;
  readonly count: number;
  readonly entities: readonly GfsbEntityPatch[];
  readonly ids: readonly number[];
}

export interface GfsbFrame {
  readonly header: GfsbHeader;
  readonly ops: readonly GfsbOp[];
  readonly fullSnapshot: boolean;
}

const COLUMN_SIZES: readonly { bit: number; size: number }[] = [
  { bit: COLUMN_X, size: 4 },
  { bit: COLUMN_Y, size: 4 },
  { bit: COLUMN_SCALE, size: 4 },
  { bit: COLUMN_ROTATION, size: 4 },
  { bit: COLUMN_RGBA, size: 4 },
  { bit: COLUMN_FRAME, size: 2 },
  { bit: COLUMN_DEPTH, size: 4 },
];

export function columnBytes(columnMask: number): number {
  let total = 0;
  for (const column of COLUMN_SIZES) {
    if ((columnMask & column.bit) !== 0) total += column.size;
  }
  return total;
}

/** Rows are padded so every entity starts on a four byte boundary. */
export function paddedColumnBytes(columnMask: number): number {
  const raw = columnBytes(columnMask);
  return raw % 4 === 0 ? raw : raw + (4 - (raw % 4));
}

function readSceneId(bytes: Uint8Array): string | null {
  let out = "";
  for (let index = 0; index < 32; index += 1) {
    const code = bytes[8 + index]!;
    if (code === 0) break;
    if (code < 32 || code > 126) return null;
    out += String.fromCharCode(code);
  }
  return out;
}

/**
 * Decodes one GFSB batch frame.
 *
 * Layout: a 64 byte header, then opCount operation blocks. An UPSERT or UPDATE block holds the
 * u32 entity ids followed by the column values in columnMask order, entity major. The column block
 * of one entity is padded to a four byte boundary, so a full row is 32 bytes when every column is
 * present. A frame whose length matches only the unpadded layout is accepted too; anything else is
 * rejected.
 */
export function decodeGfsb(bytes: ArrayBuffer): Valid<GfsbFrame> {
  if (!(bytes instanceof ArrayBuffer)) return fail("batch bytes must be an ArrayBuffer");
  if (bytes.byteLength < GFSB_HEADER_BYTES) return fail("batch frame is shorter than the header");
  const view = new DataView(bytes);
  const raw = new Uint8Array(bytes);

  const magic = view.getUint32(0, true);
  if (magic !== GFSB_MAGIC) return fail("batch frame magic does not match GFSB");
  const version = view.getUint8(4);
  if (version !== GFSB_VERSION) return fail("unsupported batch frame version");
  const frameType = view.getUint8(5);
  if (frameType !== GFSB_FRAME_BATCH) return fail("unsupported batch frame type");
  const flags = view.getUint16(6, true);
  if ((flags & ~FLAG_FULL_SNAPSHOT) !== 0) return fail("reserved batch flags are set");
  const sceneId = readSceneId(raw);
  if (sceneId === null || sceneId.length === 0) return fail("batch scene id is not printable ascii");
  const generation = view.getUint32(40, true);
  const seq = view.getUint32(44, true);
  const tick = view.getUint32(48, true);
  const opCount = view.getUint8(52);
  if (opCount === 0) return fail("batch frame carries no operations");
  if (opCount > LIMITS.opCount) return fail("batch frame operation count exceeds the limit");
  const columnMask = view.getUint8(53);
  if ((columnMask & ~COLUMN_MASK_ALL) !== 0) return fail("unknown batch column bit");
  const reservedA = view.getUint16(54, true);
  if (reservedA !== 0) return fail("reserved header bytes are not zero");
  const payloadBytes = view.getUint32(56, true);
  const reservedB = view.getUint32(60, true);
  if (reservedB !== 0) return fail("reserved header bytes are not zero");
  if (payloadBytes !== bytes.byteLength - GFSB_HEADER_BYTES) return fail("batch payload length does not match the frame");

  const ops: GfsbOp[] = [];
  let offset = GFSB_HEADER_BYTES;
  const end = GFSB_HEADER_BYTES + payloadBytes;
  const padded = paddedColumnBytes(columnMask);
  const unpacked = columnBytes(columnMask);

  for (let opIndex = 0; opIndex < opCount; opIndex += 1) {
    if (offset + GFSB_OP_HEADER_BYTES > end) return fail("batch operation header is truncated");
    const code = view.getUint8(offset);
    const opFlags = view.getUint8(offset + 1);
    if (code !== OP_UPSERT && code !== OP_UPDATE && code !== OP_REMOVE && code !== OP_CLEAR) {
      return fail("unknown batch operation code");
    }
    if ((opFlags & ~(FLAG_ADDITIVE | FLAG_VISIBLE_DEFAULT)) !== 0) return fail("reserved operation flags are set");
    const count = view.getUint16(offset + 2, true);
    const opReserved = view.getUint32(offset + 4, true);
    if (opReserved !== 0) return fail("reserved operation bytes are not zero");
    offset += GFSB_OP_HEADER_BYTES;

    if (code === OP_CLEAR) {
      if (count !== 0) return fail("clear operation carries a count");
      ops.push({ code, flags: opFlags, count: 0, entities: [], ids: [] });
      continue;
    }

    if (code === OP_REMOVE) {
      const needed = count * 4;
      if (offset + needed > end) return fail("remove operation is truncated");
      const ids: number[] = [];
      const seen = new Set<number>();
      for (let index = 0; index < count; index += 1) {
        const id = view.getUint32(offset + index * 4, true);
        if (seen.has(id)) return fail("remove operation repeats an entity id");
        seen.add(id);
        ids.push(id);
      }
      offset += needed;
      ops.push({ code, flags: opFlags, count, entities: [], ids });
      continue;
    }

    const idBytes = count * 4;
    if (offset + idBytes > end) return fail("entity id block is truncated");
    const ids = new Uint32Array(count);
    const seen = new Set<number>();
    for (let index = 0; index < count; index += 1) {
      const id = view.getUint32(offset + index * 4, true);
      if (seen.has(id)) return fail("operation repeats an entity id");
      seen.add(id);
      ids[index] = id;
    }
    offset += idBytes;

    const columnBlock = count * padded;
    const unpackedBlock = count * unpacked;
    const remaining = end - offset;
    let columnStride: number;
    if (remaining === columnBlock) columnStride = padded;
    else if (remaining === unpackedBlock) columnStride = unpacked;
    else return fail("column block length does not match the operation");

    const entities: GfsbEntityPatch[] = [];
    for (let index = 0; index < count; index += 1) {
      entities.push(readEntity(view, offset + index * columnStride, columnMask, ids[index]!));
    }
    offset += count * columnStride;
    ops.push({ code, flags: opFlags, count, entities, ids: Array.from(ids) });
  }

  if (offset !== end) return fail("batch frame has trailing bytes");
  const fullSnapshot = (flags & FLAG_FULL_SNAPSHOT) !== 0;
  if (fullSnapshot && (ops.length !== 1 || ops[0]!.code !== OP_UPSERT)) {
    return fail("a full snapshot frame carries exactly one upsert operation");
  }

  return ok({ header: { version, frameType, flags, sceneId, generation, seq, tick, opCount, columnMask, payloadBytes }, ops, fullSnapshot });
}

function readEntity(
  view: DataView,
  base: number,
  columnMask: number,
  id: number,
): GfsbEntityPatch {
  let cursor = base;
  let x = 0;
  let y = 0;
  let scale = 1;
  let rotation = 0;
  let red = 255;
  let green = 255;
  let blue = 255;
  let alpha = 255;
  let frame = 0;
  let depth = 0;
  const hasX = (columnMask & COLUMN_X) !== 0;
  const hasY = (columnMask & COLUMN_Y) !== 0;
  const hasScale = (columnMask & COLUMN_SCALE) !== 0;
  const hasRotation = (columnMask & COLUMN_ROTATION) !== 0;
  const hasRgba = (columnMask & COLUMN_RGBA) !== 0;
  const hasFrame = (columnMask & COLUMN_FRAME) !== 0;
  const hasDepth = (columnMask & COLUMN_DEPTH) !== 0;

  if (hasX) {
    x = view.getFloat32(cursor, true);
    cursor += 4;
  }
  if (hasY) {
    y = view.getFloat32(cursor, true);
    cursor += 4;
  }
  if (hasScale) {
    scale = view.getFloat32(cursor, true);
    cursor += 4;
  }
  if (hasRotation) {
    rotation = view.getFloat32(cursor, true);
    cursor += 4;
  }
  if (hasRgba) {
    red = view.getUint8(cursor);
    green = view.getUint8(cursor + 1);
    blue = view.getUint8(cursor + 2);
    alpha = view.getUint8(cursor + 3);
    cursor += 4;
  }
  if (hasFrame) {
    frame = view.getUint16(cursor, true);
    cursor += 2;
  }
  if (hasDepth) {
    depth = view.getFloat32(cursor, true);
    cursor += 4;
  }

  return {
    id,
    hasX,
    hasY,
    hasScale,
    hasRotation,
    hasRgba,
    hasFrame,
    hasDepth,
    x,
    y,
    scale,
    rotation,
    red,
    green,
    blue,
    alpha,
    frame,
    depth,
  };
}
