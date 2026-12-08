"use client";

import type { InstanceUsage } from "@goofs/types";
import { SpendTally } from "./Spend";

/** Identity and health only: what this goof is, whether it runs, and the way into every command. */
export function ControlHeader({
  name,
  version,
  running,
  usage,
  connected,
  modLabel,
  onCommands,
}: {
  name: string;
  version: number;
  running: boolean;
  usage: InstanceUsage;
  connected: boolean;
  modLabel: string;
  onCommands: () => void;
}) {
  return (
    <header className="control-head">
      <div className="control-id">
        <span className={running ? "run-state on" : "run-state"}>
          <span className="run-dot" aria-hidden />
          {running ? "Running" : "Stopped"}
        </span>
        <h1 className="control-name">
          <strong>{name}</strong>
          <span className="muted">v{version}</span>
        </h1>
      </div>

      <div className="control-head-side">
        <SpendTally usage={usage} />
        {connected ? null : (
          <span className="conn-chip" role="status">
            Reconnecting…
          </span>
        )}
        <button
          type="button"
          className="cmd-trigger"
          aria-haspopup="dialog"
          onClick={onCommands}
        >
          <span>Commands</span>
          <kbd aria-hidden>{modLabel} K</kbd>
        </button>
      </div>
    </header>
  );
}
