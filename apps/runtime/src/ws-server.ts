import { WebSocketServer, WebSocket } from "ws";
import type { Server as HttpServer } from "node:http";
import type { OverlayEvent, RuntimeEvent } from "@goofs/types";

/**
 * Keyed by **goofInstanceId**, not streamerId. A streamer has many goofs, each with its own
 * OBS Browser Source and its own control panel view; keying by streamer capped the first
 * build at one goof per streamer.
 */
const GOOF_WS_PATH = /^\/goof\/([^/]+)$/;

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
 * Parses one inbound frame, and refuses everything it does not recognise.
 *
 * Written as a hand-rolled shape check rather than a cast, because this is the only place
 * browser-supplied data enters the runtime as a *message* rather than as a request body, and
 * the socket is reachable by anyone holding an overlay URL. It grants no authority either
 * way: the worst a forged `speechEnded` or `audioEnded` can do is let a goof's next scripted
 * step start early, which is a bit that looks wrong rather than a boundary that was crossed.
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
    const goofInstanceId = match[1];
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

/**
 * The runtime is the only publisher of state; the panel connects read-only and the overlay
 * sends back exactly one kind of event (`OverlayEvent`), because playback-ended is a fact
 * only the browser holds. Both also fetch a REST snapshot on mount before subscribing,
 * because OBS reloads its Browser Source on restart and an overlay can never rely on
 * push-only sync.
 */
export function broadcast(goofInstanceId: string, event: RuntimeEvent): void {
  const set = subscribers.get(goofInstanceId);
  if (!set) return;
  const payload = JSON.stringify(event);
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) ws.send(payload);
  }
}
