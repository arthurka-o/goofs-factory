import { WebSocketServer, WebSocket } from "ws";
import type { Server as HttpServer } from "node:http";
import type { OverlayEvent, RuntimeEvent } from "@goofs/types";

/** Keyed by goofInstanceId, not streamerId: one streamer can have many goofs, each with its own overlay and panel view. */
const GOOF_WS_PATH = /^\/goof\/([^/]+)\/([^/]+)$/;

const subscribers = new Map<string, Set<WebSocket>>();

/**
 * Set once at boot. Inbound events are rare and go to exactly one place, so a registered
 * handler beats threading the manager through the socket layer.
 */
let onOverlayEvent: ((goofInstanceId: string, event: OverlayEvent) => void) | null = null;

export function setOverlayEventHandler(
  handler: (goofInstanceId: string, event: OverlayEvent) => void
): void {
  onOverlayEvent = handler;
}

/**
 * Set once at boot: the overlay token that proves the socket may read this instance's state.
 * A socket that cannot show the token cannot subscribe, and cannot report audio either.
 */
let verifyOverlayToken: ((goofInstanceId: string, token: string) => boolean) | null = null;
export function setOverlayTokenVerifier(
  verifier: (goofInstanceId: string, token: string) => boolean
): void {
  verifyOverlayToken = verifier;
}

/**
 * The socket proved it holds the overlay URL's token, so a forged speechEnded/audioEnded can
 * only start the next scripted step early.
 */
function parseOverlayEvent(raw: unknown): OverlayEvent | null {
  if (typeof raw !== "string" || raw.length > 512) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const event = parsed as Record<string, unknown>;
  if (event.type === "speechEnded") {
    if (typeof event.speechId !== "string" || event.speechId.length === 0) return null;
    return { type: "speechEnded", speechId: event.speechId };
  }
  if (event.type === "audioEnded") {
    if (typeof event.clipId !== "string" || event.clipId.length === 0) return null;
    return { type: "audioEnded", clipId: event.clipId };
  }
  return null;
}

export function attachWsServer(httpServer: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "", "http://internal");
    const match = url.pathname.match(GOOF_WS_PATH);
    if (!match) {
      socket.destroy();
      return;
    }
    const [, goofInstanceId, token] = match;
    // The token is the same one the overlay URL carries: without it, the socket is refused.
    if (!verifyOverlayToken?.(goofInstanceId, token)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      subscribe(goofInstanceId, ws);
    });
  });
}

function subscribe(goofInstanceId: string, ws: WebSocket): void {
  let set = subscribers.get(goofInstanceId);
  if (!set) {
    set = new Set();
    subscribers.set(goofInstanceId, set);
  }
  set.add(ws);
  ws.on("message", (data) => {
    const event = parseOverlayEvent(data.toString());
    if (event) onOverlayEvent?.(goofInstanceId, event);
  });
  ws.on("close", () => {
    set.delete(ws);
    if (set.size === 0) subscribers.delete(goofInstanceId);
  });
}

/** OBS reloads its Browser Source on restart, so clients must fetch a REST snapshot on mount before subscribing. */
export function broadcast(goofInstanceId: string, event: RuntimeEvent): void {
  const set = subscribers.get(goofInstanceId);
  if (!set) return;
  const payload = JSON.stringify(event);
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) ws.send(payload);
  }
}
