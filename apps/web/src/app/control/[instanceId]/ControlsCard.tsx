"use client";

import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";
import type { StoredAsset } from "@/lib/asset-types";
import { ActionDeck, deskControls } from "./ActionDeck";

/** The goof's operating surface, shared by the Rehearse and Live steps. */
export function ControlsCard({
  controls,
  values,
  running,
  onDispatch,
  onUpload,
  audioAssets,
  imageAssets,
}: {
  controls: ControlDescriptor[];
  values: Record<string, ControlValue>;
  running: boolean;
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
  audioAssets: StoredAsset[];
  imageAssets: StoredAsset[];
}) {
  return (
    <section className="card" aria-labelledby="controls-head">
      <div className="card-head">
        <h2 id="controls-head">Controls</h2>
        <span className="muted">published by the goof</span>
      </div>
      <div className="card-body">
        <ActionDeck
          controls={deskControls(controls)}
          values={values}
          disabled={!running}
          onDispatch={onDispatch}
          onUpload={onUpload}
          audioAssets={audioAssets}
          imageAssets={imageAssets}
        />
        <p className="muted hint">
          {running
            ? "Press 1–9 to fire an action without looking away."
            : "Start the goof to use its controls."}
        </p>
      </div>
    </section>
  );
}
