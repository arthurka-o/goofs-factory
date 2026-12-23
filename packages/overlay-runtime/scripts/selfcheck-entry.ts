import { decodeGfsb } from "../src/gfsb.js";
import { canonicalJson, fnv1a64OfText, hashCanonicalJson } from "../src/hash.js";
import { parseHostToView, parseSceneSpec, parseViewToHost } from "../src/protocol.js";

let failures = 0;

function check(condition: boolean, message: string): void {
  if (condition) {
    console.log("ok   " + message);
    return;
  }
  failures += 1;
  console.error("FAIL " + message);
}

interface Entity {
  id: number;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  r: number;
  g: number;
  b: number;
  a: number;
  frame: number;
  depth: number;
}

function encodeBatch(
  sceneId: string,
  generation: number,
  seq: number,
  tick: number,
  entities: Entity[],
  fullSnapshot: boolean,
): ArrayBuffer {
  const rowBytes = 32;
  const payloadBytes = 8 + entities.length * rowBytes;
  const buffer = new ArrayBuffer(64 + payloadBytes);
  const view = new DataView(buffer);
  view.setUint32(0, 0x42465347, true);
  view.setUint8(4, 1);
  view.setUint8(5, 1);
  view.setUint16(6, fullSnapshot ? 1 : 0, true);
  for (let index = 0; index < sceneId.length; index += 1) {
    view.setUint8(8 + index, sceneId.charCodeAt(index));
  }
  view.setUint32(40, generation, true);
  view.setUint32(44, seq, true);
  view.setUint32(48, tick, true);
  view.setUint8(52, 1);
  view.setUint8(53, 0x7f);
  view.setUint16(54, 0, true);
  view.setUint32(56, payloadBytes, true);
  view.setUint32(60, 0, true);
  view.setUint8(64, 1);
  view.setUint8(65, 2);
  view.setUint16(66, entities.length, true);
  view.setUint32(68, 0, true);
  let offset = 72;
  for (const entity of entities) {
    view.setUint32(offset, entity.id, true);
    offset += 4;
  }
  for (const entity of entities) {
    view.setFloat32(offset, entity.x, true);
    offset += 4;
    view.setFloat32(offset, entity.y, true);
    offset += 4;
    view.setFloat32(offset, entity.scale, true);
    offset += 4;
    view.setFloat32(offset, entity.rotation, true);
    offset += 4;
    view.setUint8(offset, entity.r);
    view.setUint8(offset + 1, entity.g);
    view.setUint8(offset + 2, entity.b);
    view.setUint8(offset + 3, entity.a);
    offset += 4;
    view.setUint16(offset, entity.frame, true);
    offset += 2;
    view.setFloat32(offset, entity.depth, true);
    offset += 4;
    view.setUint16(offset, 0, true);
    offset += 2;
  }
  return buffer;
}

check(fnv1a64OfText("") === "cbf29ce484222325", "fnv1a64 of the empty string");
check(fnv1a64OfText("a") === "af63dc4c8601ec8c", "fnv1a64 of a");
check(fnv1a64OfText("foobar") === "85944171f73967e8", "fnv1a64 of foobar");
check(
  canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }) === '{"a":[2,{"c":4,"d":3}],"b":1}',
  "canonical json sorts the keys",
);
check(
  hashCanonicalJson({ version: 1, kind: "sprites", capacity: 0 }) ===
    hashCanonicalJson({ capacity: 0, kind: "sprites", version: 1 }),
  "the spec hash ignores the key order",
);

const entities: Entity[] = [
  { id: 7, x: 1.5, y: -2.25, scale: 1, rotation: 0.5, r: 10, g: 20, b: 30, a: 255, frame: 3, depth: 0.25 },
  { id: 9, x: 100, y: 200, scale: 2, rotation: -1, r: 255, g: 0, b: 0, a: 128, frame: 0, depth: -0.5 },
];
const frame = decodeGfsb(encodeBatch("demo", 4, 11, 77, entities, false));
check(frame.ok, "a well formed batch frame decodes");
if (frame.ok) {
  const decoded = frame.value;
  check(decoded.header.sceneId === "demo", "the scene id survives the round trip");
  check(decoded.header.generation === 4 && decoded.header.seq === 11, "the header counters survive");
  check(decoded.header.tick === 77, "the logic tick survives");
  check(decoded.ops.length === 1 && decoded.ops[0]!.entities.length === 2, "both entities decode");
  const first = decoded.ops[0]!.entities[0]!;
  check(first.id === 7 && first.x === 1.5 && first.y === -2.25, "the position survives");
  check(first.red === 10 && first.green === 20 && first.blue === 30 && first.alpha === 255, "the colour survives");
  check(first.frame === 3 && first.depth === 0.25, "the frame index and depth survive");
}

const broken = encodeBatch("demo", 1, 1, 1, entities, false);
new DataView(broken).setUint32(0, 0x11223344, true);
check(!decodeGfsb(broken).ok, "a frame with the wrong magic is rejected");
const truncated = encodeBatch("demo", 1, 1, 1, entities, false).slice(0, 40);
check(!decodeGfsb(truncated).ok, "a truncated frame is rejected");
const badLength = encodeBatch("demo", 1, 1, 1, entities, false);
new DataView(badLength).setUint32(56, 999, true);
check(!decodeGfsb(badLength).ok, "a frame whose payload length does not match is rejected");

const state = parseHostToView({ tag: "state", rev: 3, state: { score: 1 }, controls: { paused: false } });
check(state.ok, "a valid state envelope is accepted");
check(!parseHostToView({ tag: "state", rev: 3, state: { score: 1 }, extra: true }).ok, "unknown fields are rejected");
check(!parseHostToView({ tag: "nope" }).ok, "an unknown tag is rejected");
check(!parseHostToView({ tag: "resize", width: 10, height: 10, dpr: 9 }).ok, "a device pixel ratio outside the range is rejected");
const big = "x".repeat(300000);
check(!parseHostToView({ tag: "state", rev: 1, state: { big } }).ok, "a state above 256 KiB is rejected");
check(parseViewToHost({ tag: "ready", protocol: 1, nonce: "abc", fingerprint: "f", bundleHash: "b", usedPrimitives: [], usedAssets: [], usedAudioCues: [] }).ok, "a ready envelope is accepted");
check(!parseViewToHost({ tag: "ready", protocol: 2, nonce: "abc", fingerprint: "f", bundleHash: "b", usedPrimitives: [], usedAssets: [], usedAudioCues: [] }).ok, "an unknown protocol version is rejected");

const spec = parseSceneSpec({ version: 1, kind: "sprites", capacity: 100 });
check(spec.ok, "a minimal scene spec is accepted");
check(!parseSceneSpec({ version: 1, kind: "sprites", capacity: 100, nope: 1 }).ok, "an unknown scene spec field is rejected");
check(!parseSceneSpec({ version: 1, kind: "visual-recipe", capacity: 100 }).ok, "a recipe scene without a seed is rejected");
const hostSpec = {
  sceneId: "rps-battle-royale",
  fingerprint: "0123456789abcdef",
  capacity: 4096,
  qualityTiers: ["high", "medium", "low"],
  initial: [{ _tag: "scene.spawn", id: "u1", kind: "rock", x: 1, y: 2 }],
};
check(parseSceneSpec(hostSpec).ok, "the host contract scene spec shape is accepted");
check(!parseSceneSpec({ ...hostSpec, nope: 1 }).ok, "an unknown host scene spec field is rejected");
check(!parseSceneSpec({ ...hostSpec, sceneId: "Bad Id" }).ok, "a bad host scene id is rejected");
check(!parseSceneSpec({ ...hostSpec, initial: [{ _tag: "scene.spawn", id: "u1", kind: "rock", x: 1 }] }).ok, "an invalid host scene initial command is rejected");

if (failures > 0) {
  console.error("selfcheck: " + failures + " checks failed");
  process.exit(1);
}
console.log("selfcheck: every check passed");
