import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function assert(condition, message) {
  if (!condition) throw new Error("assertion failed: " + message);
}

export function assertEqual(actual, expected, message) {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) throw new Error("assertion failed: " + message + " (got " + left + ", expected " + right + ")");
}

export async function assertFieldCentered(desktop, key) {
  const { top, bottom, height } = await desktop.rpc("ui.fieldInk", { key });
  // Mixed-case glyphs need not fill the entire line box symmetrically.
  assert(Math.abs(top - bottom) <= 4,
    `${key}: text in ${height}px field has ${top}px above and ${bottom}px below`);
}

export function assertNoOverflow(snapshot, label = "snapshot", rootKey) {
  assert(snapshot && typeof snapshot === "object", label + " has a UI snapshot");
  assert(
    Array.isArray(snapshot.overflowWarnings),
    label + " carries the Rune overflowWarnings diagnostic array"
  );
  for (const warning of snapshot.overflowWarnings) {
    assert(
      warning &&
        typeof warning === "object" &&
        typeof warning.path === "string" &&
        typeof warning.kind === "string" &&
        Number.isFinite(warning.overflowPt) &&
        Array.isArray(warning.ancestorKeys),
      label + " carries structured Rune overflow warnings"
    );
  }
  const warnings =
    rootKey === undefined
      ? snapshot.overflowWarnings
      : snapshot.overflowWarnings.filter((warning) => warning.ancestorKeys.includes(rootKey));
  if (warnings.length === 0) return;
  const detail = warnings
    .map(
      (warning) =>
        warning.kind +
        " " +
        warning.path +
        " " +
        warning.overflowPt.toFixed(1) +
        "pt" +
        (rootKey === undefined ? "" : " [" + warning.ancestorKeys.join(" > ") + "]")
    )
    .join("; ");
  throw new Error(
    "assertion failed: " +
      label +
      " has no Rune overflow warnings" +
      (rootKey === undefined ? "" : " under " + rootKey) +
      ": " +
      detail
  );
}

export async function waitFor(fn, options = {}) {
  const timeout = options.timeout ?? 15_000;
  const interval = options.interval ?? 25;
  const label = options.label ?? "condition";
  const started = Date.now();
  let lastError;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
      lastError = undefined;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() - started > timeout) {
      const suffix = lastError ? " (last error: " + (lastError.message ?? lastError) + ")" : "";
      throw new Error("timed out waiting for " + label + " after " + timeout + "ms" + suffix);
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

export async function expectRpcError(promise, tag) {
  let error;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  if (!error) throw new Error("expected rpc failure" + (tag ? " with tag " + tag : ""));
  if (tag) {
    const actual = error.code ?? error.error?.tag;
    if (actual !== tag) throw new Error("expected rpc tag " + tag + " but got " + actual + ": " + error.message);
  }
  return error;
}

export function expectStatus(response, status, label = "") {
  if (response.status !== status) {
    throw new Error("expected HTTP " + status + (label ? " for " + label : "") + " but got " + response.status);
  }
  return response;
}

export function tempDir(prefix = "goofs-e2e-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

export async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

export function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

export function canonicalJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return "{" + keys.map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

export async function readJson(response) {
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body, headers: response.headers, text };
}
