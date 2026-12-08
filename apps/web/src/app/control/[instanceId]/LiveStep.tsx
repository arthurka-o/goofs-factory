"use client";

import type { ChatMessage } from "@goofs/goof-sdk";
import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";
import type { InstanceSnapshot } from "@goofs/types";
import type { StoredAsset } from "@/lib/asset-types";
import { ChatFeed, ChatHead } from "./ChatFeed";
import { ControlsCard } from "./ControlsCard";
import { OverlayPreview } from "./OverlayPreview";

/** The real thing: the overlay at size, the deck, and the channel's own chat. */
export function LiveStep({
  instanceId,
  overlayToken,
  running,
  hasView,
  controls,
  values,
  audioAssets,
  imageAssets,
  messages,
  pool,
  onDispatch,
  onUpload,
  onStart,
  onStop,
}: {
  instanceId: string;
  overlayToken: string;
  running: boolean;
  hasView: boolean;
  controls: ControlDescriptor[];
  values: Record<string, ControlValue>;
  audioAssets: StoredAsset[];
  imageAssets: StoredAsset[];
  messages: ChatMessage[];
  pool: InstanceSnapshot["state"]["pool"];
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
  onStart: () => void;
  onStop: () => void;
}) {
  return (
    <section className="step-panel" aria-labelledby="live-heading">
      <div className="step-head">
        <div>
          <h2 id="live-heading">{running ? "On air" : "Off air"}</h2>
          <p className="muted">
            {running
              ? "Your real chat and the goof's controls, on one screen."
              : "The goof is stopped. Start it when you are ready."}
          </p>
        </div>
      </div>

      <div className="live-preview">
        <OverlayPreview
          instanceId={instanceId}
          overlayToken={overlayToken}
          running={running}
          hasView={hasView}
        />
      </div>

      <div className="live-stage">
        <div className="live-deck">
          <ControlsCard
            controls={controls}
            values={values}
            running={running}
            onDispatch={onDispatch}
            onUpload={onUpload}
            audioAssets={audioAssets}
            imageAssets={imageAssets}
          />
        </div>

        <div className="live-chat tc">
          <ChatHead pool={pool}>
            <span className="tc-badge">live</span>
          </ChatHead>
          <ChatFeed messages={messages} empty="Waiting for your channel." />
          <p className="tc-note">Reading your real Twitch channel.</p>
        </div>
      </div>

      <div className="step-foot">
        {running ? (
          <>
            <button type="button" className="danger step-cta" onClick={onStop}>
              Stop goof
            </button>
            <p className="muted">Takes the goof off your overlay.</p>
          </>
        ) : (
          <>
            <button type="button" className="primary step-cta" onClick={onStart}>
              Start goof
            </button>
            <p className="muted">Puts the goof on your channel.</p>
          </>
        )}
      </div>
    </section>
  );
}
