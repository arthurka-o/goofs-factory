#!/usr/bin/env node
import { createInterface } from "node:readline";
import * as esbuild from "esbuild";

import { METHODS, type RequestContext } from "./dispatch";
import { asRpcError, SidecarError } from "./errors";
import { createLogger } from "./log";

const MAX_LINE_BYTES = 16 * 1024 * 1024;
const SHUTDOWN_GRACE_MS = 30_000;

type RpcId = string | number | null;

const inflight = new Map<string, AbortController>();
const pending = new Set<Promise<void>>();
const pendingWrites: Promise<void>[] = [];
let correlation = 0;
let closing = false;

function send(message: unknown): void {
  const line = JSON.stringify(message) + "\n";
  const written = new Promise<void>((resolve) => {
    process.stdout.write(line, () => resolve());
  });
  pendingWrites.push(written);
  void written.then(() => {
    const index = pendingWrites.indexOf(written);
    if (index >= 0) pendingWrites.splice(index, 1);
  });
}

function reportError(id: RpcId, error: unknown, logRef?: string): void {
  send({ id, ok: false, error: asRpcError(error, logRef) });
}

async function runRequest(message: Record<string, unknown>): Promise<void> {
  const id = (message["id"] as RpcId) ?? null;
  const method = message["method"];
  const key = String(id);
  correlation += 1;
  const logRef = "sc-" + String(correlation);
  const log = createLogger(logRef);
  const controller = new AbortController();
  inflight.set(key, controller);

  const context: RequestContext = {
    id,
    signal: controller.signal,
    progress: (stage, text, percent) => {
      send({ id, stage, message: text, percent });
    },
    log,
  };

  try {
    if (typeof method !== "string") {
      throw new SidecarError("bad_request", "request method must be a string", { expected: "method" });
    }
    const handler = METHODS[method];
    if (!handler) {
      throw new SidecarError("unsupported", "unknown method: " + method, {
        expected: Object.keys(METHODS).sort().join(", "),
      });
    }
    const params = message["params"];
    if (params !== undefined && (typeof params !== "object" || params === null || Array.isArray(params))) {
      throw new SidecarError("bad_request", "request params must be an object", { expected: "params" });
    }
    log.log("info", "request", { method });
    const value = await handler((params ?? {}) as Record<string, unknown>, context);
    send({ id, ok: true, value });
  } catch (error) {
    log.log("error", "request failed", { method: String(method) });
    reportError(id, error, logRef);
  } finally {
    inflight.delete(key);
  }
}

function runCancel(message: Record<string, unknown>): void {
  const id = message["id"] as RpcId;
  const controller = inflight.get(String(id));
  if (!controller) return;
  controller.abort();
}

function handleLine(line: string): void {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  if (Buffer.byteLength(trimmed, "utf8") > MAX_LINE_BYTES) {
    reportError(null, new SidecarError("bad_request", "request line exceeds the sidecar line budget"));
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    reportError(null, new SidecarError("bad_request", "request line is not valid JSON"));
    return;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    reportError(null, new SidecarError("bad_request", "request must be a JSON object"));
    return;
  }
  const message = parsed as Record<string, unknown>;
  if (typeof message["method"] === "string") {
    if (message["method"] === "cancel") {
      runCancel(message);
      return;
    }
    const running = runRequest(message);
    pending.add(running);
    void running.then(() => pending.delete(running));
    return;
  }
  if (message["id"] !== undefined) {
    runCancel(message);
    return;
  }
  reportError(null, new SidecarError("bad_request", "request needs a method and an id"));
}

async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  const timer = setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS);
  timer.unref?.();
  await Promise.allSettled(Array.from(pending));
  await Promise.allSettled(pendingWrites.slice());
  esbuild.stop();
  process.exit(0);
}

function main(): void {
  const reader = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });

  reader.on("line", (line) => handleLine(line));
  reader.on("close", () => {
    void shutdown();
  });

  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

main();
