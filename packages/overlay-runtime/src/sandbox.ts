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

/**
 * Mounts the view bundle in an opaque origin sandboxed iframe.
 *
 * The iframe carries sandbox="allow-scripts" without allow-same-origin, so its origin is the
 * string "null" and the parent cannot reach into it. Identity is the nonce plus exclusive
 * possession of the message port that the handshake transfers.
 */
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
        viewport: options.viewport,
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

  sendHello();
  const retry = setInterval(() => {
    if (settled || disposed) {
      clearInterval(retry);
      return;
    }
    sendHello();
  }, 150);

  const observer = new ResizeObserver(() => {
    if (settled || disposed) return;
    const box = iframe.getBoundingClientRect();
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3);
    for (const port of ports) {
      port.postMessage({
        tag: "resize",
        width: Math.round(box.width),
        height: Math.round(box.height),
        dpr,
      });
    }
  });
  observer.observe(iframe);
  listeners.push(() => observer.disconnect());

  const timer = setTimeout(() => {
    if (settled || disposed) return;
    options.onStatus?.("failed", "the view did not answer the handshake");
    rejectReady(new Error("the view did not answer the handshake"));
  }, timeout);

  return {
    iframe,
    ready,
    post(message: HostToView): void {
      if (disposed) return;
      for (const port of ports) port.postMessage(message);
    },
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
