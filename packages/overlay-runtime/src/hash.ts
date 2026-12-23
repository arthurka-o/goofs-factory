const OFFSET_BASIS = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

export class Fnv1a64 {
  #hash = OFFSET_BASIS;

  update(bytes: Uint8Array): this {
    let hash = this.#hash;
    for (let index = 0; index < bytes.length; index += 1) {
      hash ^= BigInt(bytes[index]!);
      hash = (hash * PRIME) & MASK_64;
    }
    this.#hash = hash;
    return this;
  }

  digest(): string {
    return this.#hash.toString(16).padStart(16, "0");
  }
}

export function fnv1a64(bytes: Uint8Array): string {
  return new Fnv1a64().update(bytes).digest();
}

export function fnv1a64OfText(text: string): string {
  return fnv1a64(new TextEncoder().encode(text));
}

/** Canonical JSON: object keys sorted, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    let out = "[";
    for (let index = 0; index < value.length; index += 1) {
      if (index > 0) out += ",";
      out += canonicalJson(value[index]);
    }
    return out + "]";
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    let out = "{";
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]!;
      if (index > 0) out += ",";
      out += JSON.stringify(key) + ":" + canonicalJson(record[key]);
    }
    return out + "}";
  }
  return "null";
}

export function hashCanonicalJson(value: unknown): string {
  return fnv1a64OfText(canonicalJson(value));
}
