"use client";

import type { ChatMessage } from "@goofs/goof-sdk";
import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";
import type { InstanceSnapshot } from "@goofs/types";
import type { StoredAsset } from "@/lib/asset-types";
import { ChatFeed, ChatHead } from "./ChatFeed";
import { ControlsCard } from "./ControlsCard";

/** Controls first: OBS already shows the overlay, so preview is a pop-out and chat is optional. */
export function LiveStep({
  instanceId,
  overlayToken,
  running,
  controls,
  values,
  audioAssets,
  imageAssets,
  messages,
  pool,
  chatOpen,
  onToggleChat,
  onDispatch,
  onUpload,
  onStart,
  onStop,
}: {
  instanceId: string;
  overlayToken: string;
  running: boolean;
  controls: ControlDescriptor[];
  values: Record<string, ControlValue>;
  audioAssets: StoredAsset[];
  imageAssets: StoredAsset[];
  messages: ChatMessage[];
  pool: InstanceSnapshot["state"]["pool"];
  chatOpen: boolean;
  onToggleChat: () => void;
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
  onStart: () => void;
  onStop: () => void;
}) {
  const openPreview = () => {
    window.open(
      `/overlay/${instanceId}/${overlayToken}`,
      `goof-preview-${instanceId}`,
      "width=1280,height=760"
    );
  };

  return (
    <section className="step-panel" aria-labelledby="live-heading">
      <div className="step-head">
        <div>
          <h2 id="live-heading">{running ? "On air" : "Off air"}</h2>
          <p className="muted">
            {running
              ? "The goof is on your channel. Run the show from here."
              : "The goof is stopped. Start it to use its controls."}
          </p>
        </div>
      </div>

      <div className="live-toolbar">
        <button
          type="button"
          className="btn-quiet live-preview-btn"
          onClick={openPreview}
          disabled={!running}
          aria-label={
            running ? "Preview the overlay" : "Preview the overlay (blank until the goof runs)"
          }
          title={
            running
              ? "Open the overlay in a popup window."
              : "The overlay is blank until the goof runs."
          }
        >
          Preview
        </button>
        <button
          type="button"
          className="live-chat-toggle"
          aria-pressed={chatOpen}
          aria-controls="live-chat"
          onClick={onToggleChat}
        >
          <span className="live-chat-track" aria-hidden="true">
            <span className="live-chat-thumb" />
          </span>
          Chat
        </button>
      </div>

      <div className={chatOpen ? "live-stage" : "live-stage live-stage-solo"}>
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

        <section
          id="live-chat"
          className="live-chat tc"
          aria-label="Stream chat"
          hidden={!chatOpen}
        >
          <ChatHead pool={pool}>
            <span className="tc-badge">live</span>
          </ChatHead>
          <ChatFeed
            messages={messages}
            active={chatOpen}
            empty={running ? "Waiting for your channel." : "Start the goof to see chat."}
          />
          <p className="tc-note">
            {running
              ? "Reading your real Twitch channel."
              : "Chat appears here once the goof is running."}
          </p>
        </section>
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
