import { Component, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { JsonValue } from "@goofs/goof-sdk/json";
import type { ViewComponent } from "@goofs/goof-sdk/view";
import { connectHostBridge, getStandaloneBridge, type Bridge } from "./bridge.js";
import { OverlayProvider, useOverlay } from "./context.js";
import { injectBaseStyles } from "./css/styles.js";
import { defaultTokens, tokenCssVars } from "./tokens.js";

export interface BootPayload {
  readonly protocol: number;
  readonly nonce?: string;
  readonly viewKey?: string;
  readonly fingerprint?: string;
  readonly bundleHash?: string;
  readonly usedPrimitives?: readonly string[];
  readonly usedAssets?: readonly string[];
  readonly usedAudioCues?: readonly string[];
}

function readBootPayload(): BootPayload | null {
  const boot = (globalThis as { __GOOF_BOOT__?: BootPayload }).__GOOF_BOOT__;
  if (!boot || typeof boot !== "object") return null;
  return boot;
}

export interface MountViewOptions {
  readonly root?: HTMLElement | null;
  readonly bridge?: Bridge;
  readonly handshakeTimeoutMs?: number;
  readonly state?: JsonValue;
  readonly controls?: Readonly<Record<string, JsonValue>>;
}

interface ErrorBoundaryProps {
  readonly bridge: Bridge;
  readonly children: ReactNode;
}

interface ErrorBoundaryState {
  readonly failed: boolean;
}

/** A failing subtree renders nothing and reports once to the host. */
class OverlayErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.bridge.send({
      tag: "error",
      phase: "error-boundary",
      message: error.message,
      stack: error.stack,
      componentStack: info.componentStack ?? undefined,
    });
  }

  override render(): ReactNode {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

function ViewHost({ view: View }: { readonly view: ViewComponent }): ReactNode {
  const { snapshot } = useOverlay();
  if (!snapshot.hasState) return null;
  return <View state={snapshot.state} controls={snapshot.controls} />;
}

const reportedErrors = new Set<string>();

function reportUncaught(bridge: Bridge, phase: "boot" | "render" | "unhandled", message: string, stack?: string): void {
  const key = phase + ":" + message;
  if (reportedErrors.has(key)) return;
  reportedErrors.add(key);
  bridge.send({ tag: "error", phase, message, stack });
}

function installErrorReporting(bridge: Bridge): () => void {
  const onError = (event: ErrorEvent): void => {
    reportUncaught(bridge, "unhandled", event.message, event.error?.stack);
  };
  const onRejection = (event: PromiseRejectionEvent): void => {
    const reason = event.reason instanceof Error ? event.reason.message : String(event.reason);
    reportUncaught(bridge, "unhandled", reason);
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}

async function resolveBridge(options: MountViewOptions): Promise<Bridge> {
  if (options.bridge) return options.bridge;
  const timeout = options.handshakeTimeoutMs ?? 5000;
  try {
    return await connectHostBridge(timeout);
  } catch {
    return getStandaloneBridge();
  }
}

/** Mounts a generated view into the sandboxed iframe document. */
export async function mountView(view: ViewComponent, options: MountViewOptions = {}): Promise<void> {
  injectBaseStyles();
  const root = options.root ?? document.getElementById("root") ?? document.body;
  if (!root) return;
  const bridge = await resolveBridge(options);
  const boot = readBootPayload();
  const theme = bridge.getSnapshot().theme ?? defaultTokens;
  const vars = tokenCssVars(theme);
  for (const [name, value] of Object.entries(vars)) {
    document.documentElement.style.setProperty(name, value);
  }
  bridge.subscribe(() => {
    const current = bridge.getSnapshot().theme;
    if (!current) return;
    for (const [name, value] of Object.entries(tokenCssVars(current))) {
      document.documentElement.style.setProperty(name, value);
    }
  });
  if (options.state !== undefined) {
    bridge.setState(options.state, options.controls);
  }
  const cleanup = installErrorReporting(bridge);
  createRoot(root).render(
    <OverlayProvider bridge={bridge}>
      <OverlayErrorBoundary bridge={bridge}>
        <ViewHost view={view} />
      </OverlayErrorBoundary>
    </OverlayProvider>,
  );
  bridge.send({
    tag: "ready",
    protocol: 1,
    nonce: boot?.nonce ?? "",
    fingerprint: boot?.fingerprint ?? "",
    bundleHash: boot?.bundleHash ?? "",
    usedPrimitives: boot?.usedPrimitives ?? [],
    usedAssets: boot?.usedAssets ?? [],
    usedAudioCues: boot?.usedAudioCues ?? [],
  });
  window.addEventListener("pagehide", cleanup, { once: true });
}
