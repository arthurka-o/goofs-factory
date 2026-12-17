export type Valid<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export function ok<T>(value: T): Valid<T> {
  return { ok: true, value };
}

export function fail<T = never>(error: string): Valid<T> {
  return { ok: false, error };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isUint32(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}

/** Contract ids are ASCII [a-z0-9_-]{1,64}; the check is explicit, not a regular expression. */
export function isIdentifier(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const length = value.length;
  if (length < 1 || length > 64) return false;
  for (let index = 0; index < length; index += 1) {
    const code = value.charCodeAt(index);
    const lower = code >= 97 && code <= 122;
    const digit = code >= 48 && code <= 57;
    if (!lower && !digit && code !== 95 && code !== 45) return false;
  }
  return true;
}

export function isByteLength(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** Returns an error description, or null when the value is a bounded JSON value. */
export function checkJsonValue(value: unknown, depth = 0): string | null {
  if (depth > 32) return "json nesting exceeds 32 levels";
  if (value === null) return null;
  switch (typeof value) {
    case "boolean":
      return null;
    case "number":
      return Number.isFinite(value) ? null : "json number is not finite";
    case "string":
      return value.length <= 1048576 ? null : "json string exceeds 1 MiB";
    case "object": {
      if (Array.isArray(value)) {
        if (value.length > 4096) return "json array exceeds 4096 entries";
        for (const item of value) {
          const error = checkJsonValue(item, depth + 1);
          if (error) return error;
        }
        return null;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record);
      if (keys.length > 4096) return "json object exceeds 4096 keys";
      for (const key of keys) {
        if (key.length > 512) return "json key exceeds 512 characters";
        const error = checkJsonValue(record[key], depth + 1);
        if (error) return error;
      }
      return null;
    }
    default:
      return "json value type is not serialisable";
  }
}

const encoder = new TextEncoder();

export function jsonByteLength(value: unknown): number {
  return encoder.encode(JSON.stringify(value === undefined ? null : value)).length;
}

export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
