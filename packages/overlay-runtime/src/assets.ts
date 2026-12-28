import { parseBootConfig, type OverlayBootConfig } from "./config.js";
import { SHELL_CONFIG_ELEMENT_ID } from "./csp.js";

const request: RequestInit = { credentials: "same-origin", cache: "no-store" };
const local: RequestInit = { ...request, mode: "same-origin", redirect: "error", referrerPolicy: "no-referrer" };
const maxPageBytes = 2 * 1024 * 1024;
// The bridge drops replies after 10s. Fetch keeps this deadline through the caller's body read.
const assetTimeoutMs = 8000;

async function requestAsset(url: string, options: RequestInit, signal = AbortSignal.timeout(assetTimeoutMs)): Promise<Response> {
  const response = await fetch(url, { ...options, signal }).catch(() => {
    throw new Error("the asset request failed");
  });
  if (!response.ok) void response.body?.cancel().catch(() => undefined);
  return response;
}

async function readPage(url: string, signal: AbortSignal): Promise<OverlayBootConfig | undefined> {
  const response = await fetch(url, { ...local, signal });
  if (response.status !== 200 || !/^text\/html(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    void response.body?.cancel().catch(() => undefined);
    return;
  }
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let html = "";
  let remaining = maxPageBytes;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    remaining -= chunk.value.byteLength;
    if (remaining < 0) {
      await reader.cancel();
      return;
    }
    html += decoder.decode(chunk.value, { stream: true });
  }
  html += decoder.decode();
  // Read only the desktop's JSON block as text. Even an inert HTML document can load subresources.
  const marker = `<script type="application/json" id="${SHELL_CONFIG_ELEMENT_ID}">`;
  const start = html.indexOf(marker);
  if (start < 0 || html.lastIndexOf(marker) !== start) return;
  const end = html.indexOf("</script>", start);
  if (end < 0) return;
  const parsed = parseBootConfig(JSON.parse(html.slice(start + marker.length, end)));
  return parsed.ok ? parsed.value : undefined;
}

type FetchAsset = (id: string, url: string) => Promise<Response>;

function authenticatedPage(config: OverlayBootConfig, location: Location): string | undefined {
  const path = "/obs/" + config.instanceId;
  if (location?.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(location.hostname) ||
      location.pathname !== path || !/^[a-zA-Z0-9._:-]{1,64}$/.test(config.instanceId)) return;
  // The host always advertises its numeric loopback socket, including pages opened via localhost.
  const socket = `ws://${location.host.replace(/^localhost\b/, "127.0.0.1")}/ws${path}?key=`;
  if (!config.wsUrl?.startsWith(socket)) return;
  const key = config.wsUrl.slice(socket.length);
  if (/^[a-f0-9]{48}$/.test(key)) return location.origin + path + "?key=" + key;
}

export async function previewRetired(config: OverlayBootConfig, location: Location): Promise<boolean> {
  const page = authenticatedPage(config, location);
  if (!page) return false;
  try {
    const response = await fetch(page, { ...local, signal: AbortSignal.timeout(5000) });
    void response.body?.cancel().catch(() => undefined);
    return response.status === 404;
  } catch {
    return false;
  }
}

export function createAssetFetcher(config: OverlayBootConfig, location: Location): FetchAsset {
  const direct: FetchAsset = (_, url) => requestAsset(url, request);
  const page = authenticatedPage(config, location);
  if (!page) return direct;
  const prefix = location.pathname + "/assets/";
  if (!config.viewScriptUrl.startsWith(prefix)) return direct;
  const view = /^([a-f0-9]{64})\?ticket=([\w-]+)$/.exec(config.viewScriptUrl.slice(prefix.length));
  if (!view?.[2]) return direct;
  const viewPath = prefix + view[1] + "?ticket=";
  const original = view[2];
  const paths = new Map<string, string>();
  for (const [id, asset] of Object.entries(config.assets ?? {})) {
    if (!asset.sha256 || !/^[a-f0-9]{64}$/.test(asset.sha256)) continue;
    for (const kind of ["", "media-"]) {
      const base = prefix + kind + asset.sha256 + "?ticket=";
      if (asset.url === base + original) paths.set(id, base);
    }
  }

  const origin = location.origin;
  let ticket = original;
  let refreshing: { done: Promise<void>; controller: AbortController; users: number } | undefined;
  const renew = async (signal: AbortSignal): Promise<void> => {
    const next = await readPage(page, signal);
    if (signal.aborted || !next || next.instanceId !== config.instanceId || next.wsUrl !== config.wsUrl ||
        !next.viewScriptUrl.startsWith(viewPath)) return;
    const candidate = next.viewScriptUrl.slice(viewPath.length);
    if (!/^[\w-]+$/.test(candidate)) return;
    for (const [id, base] of paths) {
      const before = config.assets?.[id];
      const after = next.assets?.[id];
      if (!before || !after || after.url !== base + candidate || after.sha256 !== before.sha256 ||
          after.mime !== before.mime || after.bytes !== before.bytes) return;
    }
    ticket = candidate;
  };

  return async (id, url) => {
    const base = paths.get(id);
    if (!base || url !== base + original) return direct(id, url);
    const used = ticket;
    const signal = AbortSignal.timeout(assetTimeoutMs);
    const get = () => requestAsset(origin + base + ticket, local, signal);
    const response = await get();
    if (response.status !== 403) return response;
    if (used === ticket) {
      if (!refreshing) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        // Keep page URLs and parser errors out of diagnostics; a failed refresh preserves the original 403.
        const done = renew(controller.signal).catch(() => undefined).finally(() => clearTimeout(timer));
        refreshing = { done, controller, users: 0 };
      }
      const shared = refreshing;
      shared.users++;
      await Promise.race([
        shared.done,
        new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true })),
      ]);
      // Other images or cues may still need the same renewal.
      if (--shared.users === 0) {
        refreshing = undefined;
        shared.controller.abort();
      }
      signal.throwIfAborted();
    }
    return used === ticket ? response : get();
  };
}
