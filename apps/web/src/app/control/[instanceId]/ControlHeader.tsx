"use client";

import type { InstanceUsage } from "@goofs/types";
import { MoreMenu } from "./MoreMenu";
import { SpendTally } from "./Spend";

/** Identity and health only: what this goof is, whether it runs, and where the overflow lives. */
export function ControlHeader({
  name,
  version,
  running,
  usage,
  connected,
  onAsk,
  onDeveloper,
  onReset,
}: {
  name: string;
  version: number;
  running: boolean;
  usage: InstanceUsage;
  connected: boolean;
  onAsk: () => void;
  onDeveloper: () => void;
  onReset: () => void;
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
        <MoreMenu onAsk={onAsk} onDeveloper={onDeveloper} onReset={onReset} />
      </div>
    </header>
  );
}
