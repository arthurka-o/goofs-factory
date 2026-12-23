import { bootShell, type OverlayShellApi } from "./shell.js";

declare global {
  interface Window {
    __GOOFS_OVERLAY__?: OverlayShellApi;
    __GOOFS_OVERLAY_ERROR__?: string;
  }
}

function start(): void {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => start(), { once: true });
    return;
  }
  void bootShell()
    .then((api) => {
      window.__GOOFS_OVERLAY__ = api;
    })
    .catch((error: unknown) => {
      window.__GOOFS_OVERLAY_ERROR__ =
        error instanceof Error ? error.stack ?? error.message : String(error);
    });
}

start();
