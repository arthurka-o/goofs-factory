import { WebSocketServer, WebSocket } from "ws";
import type { Server as HttpServer } from "node:http";
import type { RuntimeEvent } from "@goofs/types";

/**
 * Keyed by **goofInstanceId**, not streamerId. A streamer has many goofs, each with its own
 * OBS Browser Source and its own control panel view; keying by streamer capped the first
 * build at one goof per streamer.
 */
const GOOF_WS_PATH = /^\/goof\/([^/]+)$/;

const subscribers = new Map<string, Set<WebSocket>>();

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
  ws.on("close", () => {
    set.delete(ws);
    if (set.size === 0) subscribers.delete(goofInstanceId);
  });
}

/**
 * The runtime is the only publisher; the overlay and the control panel connect read-only.
 * Both also fetch a REST snapshot on mount before subscribing, because OBS reloads its
 * Browser Source on restart and an overlay can never rely on push-only sync.
 */
export function broadcast(goofInstanceId: string, event: RuntimeEvent): void {
  const set = subscribers.get(goofInstanceId);
  if (!set) return;
  const payload = JSON.stringify(event);
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) ws.send(payload);
  }
}
