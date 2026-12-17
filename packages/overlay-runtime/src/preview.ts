import type { OverlayBootConfig } from "./config.js";
import type { JsonValue } from "./protocol.js";
import { bootShell, type OverlayShellApi } from "./shell.js";

export interface PreviewState {
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  readonly state: JsonValue;
}

export interface PreviewOptions {
  readonly config: OverlayBootConfig;
  readonly states?: readonly PreviewState[];
  readonly container?: HTMLElement;
  readonly onAccept?: (payload: { stateId: string; digest: string }) => void;
}

export interface PreviewHandle {
  readonly shell: OverlayShellApi;
  selectState(stateId: string): void;
  errors(): { at: number; kind: string; message: string }[];
  summary(): unknown;
  dispose(): void;
}

/**
 * The preview harness: the same sandboxed mount as the live overlay, plus state chips, the error
 * log and the scene summary. It never accepts a candidate on its own.
 */
export async function mountPreview(options: PreviewOptions): Promise<PreviewHandle> {
  const states = options.states ?? [];
  const panel = document.createElement("div");
  panel.style.cssText = [
    "position:fixed",
    "top:12px",
    "left:12px",
    "z-index:1000",
    "max-width:420px",
    "max-height:80vh",
    "overflow:auto",
    "padding:12px",
    "border-radius:8px",
    "background:rgba(22,22,22,0.92)",
    "color:#fafafa",
    "font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace",
  ].join(";");
  (options.container ?? document.body).appendChild(panel);

  const chips = document.createElement("div");
  chips.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px";
  panel.appendChild(chips);

  const log = document.createElement("pre");
  log.style.cssText = "margin:0;white-space:pre-wrap;opacity:0.85";
  panel.appendChild(log);

  let current = states[0]?.id ?? "";
  const shell = await bootShell({ config: options.config });

  const renderChips = (): void => {
    chips.textContent = "";
    for (const state of states) {
      const button = document.createElement("button");
      button.textContent = state.label;
      button.style.cssText = [
        "cursor:pointer",
        "border:1px solid " + (state.id === current ? "#3b5cf6" : "#ffffff33"),
        "border-radius:4px",
        "background:" + (state.id === current ? "#3b5cf6" : "transparent"),
        "color:#fafafa",
        "padding:2px 8px",
      ].join(";");
      button.addEventListener("click", () => {
        current = state.id;
        shell.setState(state.state);
        renderChips();
      });
      chips.appendChild(button);
    }
  };
  renderChips();

  const refresh = (): void => {
    const health = shell.getHealth();
    const summaries = shell.getSummaries();
    const lines = [
      "phase: " + shell.phase + "  backend: " + (shell.getBackend() ?? "none"),
      "rev: " + shell.getRev(),
      "",
      "health:",
      ...health.slice(-8).map((event) => "  " + event.kind + ": " + event.message),
      "",
      "scenes:",
      ...summaries.map(
        (summary) =>
          "  " +
          summary.sceneId +
          " drawn " +
          summary.drawnCount +
          "/" +
          summary.visibleCount +
          " tier " +
          summary.qualityTier +
          " hash " +
          summary.entityHash,
      ),
      "",
      "audio:",
      ...shell.getAudioCalls().map((call) => "  " + call.cue),
    ];
    log.textContent = lines.join("\n");
  };
  const timer = window.setInterval(refresh, 500);
  refresh();

  if (states.length > 0 && states[0]) shell.setState(states[0].state);

  return {
    shell,
    selectState(stateId: string): void {
      const state = states.find((entry) => entry.id === stateId);
      if (!state) return;
      current = stateId;
      shell.setState(state.state);
      renderChips();
    },
    errors: () => shell.getHealth().filter((event) => event.kind === "view"),
    summary: () => shell.getSummaries(),
    dispose(): void {
      window.clearInterval(timer);
      shell.dispose();
      panel.remove();
    },
  };
}
