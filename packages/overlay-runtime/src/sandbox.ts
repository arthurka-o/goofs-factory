import { buildViewDocument } from "./csp.js";
import {
  parseViewToHost,
  type AssetRequestMessage,
  type HostToView,
  type ReadyMessage,
  type ThemeTokens,
  type ViewToHost,
} from "./protocol.js";

export type SandboxStatus = "mounting" | "ready" | "failed" | "disposed";

export interface SandboxOptions {
  readonly container: HTMLElement;
  readonly viewScriptUrl: string;
  readonly viewKey: string;
  readonly nonce: string;
  readonly theme: ThemeTokens;
  readonly viewport: { readonly width: number; readonly height: number; readonly dpr: number };
  readonly onViewport?: (viewport: SandboxOptions["viewport"]) => void;
  readonly handshakeTimeoutMs?: number;
  readonly onMessage: (message: ViewToHost) => void;
  readonly onStatus?: (status: SandboxStatus, detail?: string) => void;
  readonly onError?: (message: ViewToHost) => void;
}

export interface SandboxHandle {
  readonly iframe: HTMLIFrameElement;
  readonly ready: Promise<ReadyMessage>;
  post(message: HostToView): void;
  dispose(): void;
}

/** Mounts the view in an opaque-origin allow-scripts iframe; nonce and port carry identity. */
export async function mountSandboxedView(options: SandboxOptions): Promise<SandboxHandle> {
  const timeout = options.handshakeTimeoutMs ?? 5000;
  options.onStatus?.("mounting");

  const script = await fetchViewScript(options.viewScriptUrl);
  const viewDocument = buildViewDocument({
    nonce: options.nonce,
    viewKey: options.viewKey,
    script,
  });

  const iframe = document.createElement("iframe");
  iframe.id = "goofs-view-frame";
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("allow", "");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("title", "Goofs view");
  iframe.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;background:transparent";
  iframe.srcdoc = viewDocument;
  options.container.appendChild(iframe);

  let settled = false;
  let disposed = false;
  let lastRequestId = 0;
  const ports: MessagePort[] = [];
  const listeners: (() => void)[] = [];

  let resolveReady: (message: ReadyMessage) => void = () => undefined;
  let rejectReady: (error: Error) => void = () => undefined;
  const ready = new Promise<ReadyMessage>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  const handleMessage = (message: ViewToHost): void => {
    if (disposed) return;
    if (message.tag === "ready") {
      if (message.nonce !== options.nonce) return;
      if (!settled) {
        settled = true;
        options.onStatus?.("ready");
        resolveReady(message);
      }
      return;
    }
    if (message.tag === "asset.request" || message.tag === "audio") {
      const requestId = (message as AssetRequestMessage).requestId;
      if (requestId <= lastRequestId) return;
      lastRequestId = requestId;
    }
    options.onMessage(message);
  };

  const onWindowMessage = (event: MessageEvent): void => {
    if (event.source !== iframe.contentWindow) return;
    const parsed = parseViewToHost(event.data);
    if (!parsed.ok) return;
    handleMessage(parsed.value);
  };
  window.addEventListener("message", onWindowMessage);
  listeners.push(() => window.removeEventListener("message", onWindowMessage));

  const post = (message: HostToView): void => {
    if (disposed) return;
    for (const port of ports) port.postMessage(message);
  };

  let viewport = options.viewport;
  const updateViewport = (): void => {
    if (disposed) return;
    // The iframe lays out in CSS pixels, before any preview transform or renderer resolution.
    const width = iframe.clientWidth;
    const height = iframe.clientHeight;
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3);
    if (!width || !height) return;
    if (viewport.width === width && viewport.height === height && viewport.dpr === dpr) return;
    viewport = { width, height, dpr };
    options.onViewport?.(viewport);
    post({ tag: "resize", ...viewport });
  };

  const sendHello = (): void => {
    if (disposed || settled) return;
    const channel = new MessageChannel();
    ports.push(channel.port1);
    channel.port1.onmessage = (event: MessageEvent) => {
      const parsed = parseViewToHost(event.data);
      if (!parsed.ok) {
        options.onError?.({
          tag: "error",
          phase: "render",
          message: "the view sent an invalid message: " + parsed.error,
        });
        return;
      }
      handleMessage(parsed.value);
    };
    channel.port1.start();
    iframe.contentWindow?.postMessage(
      {
        tag: "hello",
        protocol: 1,
        nonce: options.nonce,
        theme: options.theme,
        viewport,
      },
      "*",
      [channel.port2],
    );
  };

  await new Promise<void>((resolve) => {
    if (iframe.contentDocument?.readyState === "complete") {
      resolve();
      return;
    }
    iframe.addEventListener("load", () => resolve(), { once: true });
    setTimeout(resolve, timeout);
  });

  const observer = new ResizeObserver(updateViewport);
  observer.observe(iframe);
  listeners.push(() => observer.disconnect());

  // Moving between screens can change the pixel ratio without resizing the CSS box.
  let resolution: MediaQueryList;
  const watchResolution = (): void => {
    if (disposed) return;
    resolution = window.matchMedia("(resolution: " + window.devicePixelRatio + "dppx)");
    resolution.addEventListener("change", watchResolution, { once: true });
    updateViewport();
  };
  watchResolution();
  listeners.push(() => resolution.removeEventListener("change", watchResolution));

  sendHello();
  const retry = setInterval(() => {
    if (settled || disposed) {
      clearInterval(retry);
      return;
    }
    sendHello();
  }, 150);

  const timer = setTimeout(() => {
    if (settled || disposed) return;
    options.onStatus?.("failed", "the view did not answer the handshake");
    rejectReady(new Error("the view did not answer the handshake"));
  }, timeout);

  return {
    iframe,
    ready,
    post,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      settled = true;
      clearInterval(retry);
      clearTimeout(timer);
      for (const port of ports) port.close();
      for (const remove of listeners) remove();
      iframe.remove();
      options.onStatus?.("disposed");
      rejectReady(new Error("the view was disposed"));
    },
  };
}

async function fetchViewScript(url: string): Promise<string> {
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store" });
  if (!response.ok) throw new Error("the view bundle could not be fetched: " + response.status);
  const text = await response.text();
  if (text.length === 0) throw new Error("the view bundle is empty");
  if (text.length > 4 * 1024 * 1024) throw new Error("the view bundle exceeds the size budget");
  return text;
}
