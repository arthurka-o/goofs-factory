"use client";

import type { ChatMessage } from "@goofs/goof-sdk";
import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";
import type { ChatMode, InstanceSnapshot } from "@goofs/types";
import type { StoredAsset } from "@/lib/asset-types";
import { ControlsCard } from "./ControlsCard";
import { OverlayPreview } from "./OverlayPreview";
import { RehearseChat, type ActiveTake, type TakeEvent } from "./RehearseChat";

/** The step where a take is actually tried: preview, simulated chat and the deck together. */
export function RehearseStep({
  instanceId,
  overlayToken,
  running,
  hasView,
  chatMode,
  switchingMode,
  rehearsal,
  pool,
  messages,
  activeTake,
  takeEvents,
  controls,
  values,
  audioAssets,
  imageAssets,
  onSwitchChatMode,
  onInject,
  onPlayTake,
  onCloseTake,
  onTakeStep,
  onSetFiller,
  onDispatch,
  onUpload,
  onGoLive,
  onStart,
}: {
  instanceId: string;
  overlayToken: string;
  running: boolean;
  hasView: boolean;
  chatMode: ChatMode;
  switchingMode: boolean;
  rehearsal: InstanceSnapshot["rehearsal"];
  pool: InstanceSnapshot["state"]["pool"];
  messages: ChatMessage[];
  activeTake: ActiveTake | null;
  takeEvents: TakeEvent[];
  controls: ControlDescriptor[];
  values: Record<string, ControlValue>;
  audioAssets: StoredAsset[];
  imageAssets: StoredAsset[];
  onSwitchChatMode: (mode: ChatMode) => void;
  onInject: (userLogin: string, text: string) => void;
  onPlayTake: (index: number, mode: "auto" | "step") => void;
  onCloseTake: () => void;
  onTakeStep: () => void;
  onSetFiller: (on: boolean) => void;
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
  onGoLive: () => void;
  onStart: () => void;
}) {
  return (
    <section className="step-panel" aria-labelledby="rehearse-heading">
      <div className="step-head">
        <div>
          <h2 id="rehearse-heading">Try it before you go live</h2>
          <p className="muted">A take, some fake viewers, and the real controls.</p>
        </div>
        <div className="chat-source">
          <span className="muted">Chat source</span>
          <span className="seg seg-sm">
            <button
              type="button"
              className={chatMode === "dry" ? "seg-on" : ""}
              aria-pressed={chatMode === "dry"}
              disabled={switchingMode}
              onClick={() => onSwitchChatMode("dry")}
            >
              Simulated
            </button>
            <button
              type="button"
              className={chatMode === "live" ? "seg-on seg-live" : ""}
              aria-pressed={chatMode === "live"}
              disabled={switchingMode}
              onClick={() => onSwitchChatMode("live")}
            >
              Live chat
            </button>
          </span>
          {switchingMode ? (
            <span className="seg-spin" role="status" aria-label="Switching chat source" />
          ) : null}
        </div>
      </div>

      <div className="rehearse-stage">
        <div className="rehearse-preview">
          <OverlayPreview
            instanceId={instanceId}
            overlayToken={overlayToken}
            running={running}
            unmuted
            hasView={hasView}
          />
        </div>

        <div className="rehearse-chat">
          <RehearseChat
            chatMode={chatMode}
            running={running}
            rehearsal={rehearsal}
            pool={pool}
            messages={messages}
            activeTake={activeTake}
            takeEvents={takeEvents}
            onInject={onInject}
            onPlayTake={onPlayTake}
            onCloseTake={onCloseTake}
            onTakeStep={onTakeStep}
            onSetFiller={onSetFiller}
          />
        </div>

        <div className="rehearse-deck">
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
      </div>

      <div className="step-foot">
        {running ? (
          <>
            <button type="button" className="primary step-cta" onClick={onGoLive}>
              Go live <span aria-hidden>→</span>
            </button>
            <p className="muted">Switches the panel to your real channel.</p>
          </>
        ) : (
          <>
            <button type="button" className="primary step-cta" onClick={onStart}>
              Start rehearsal
            </button>
            <p className="muted">Starts the goof so its controls respond.</p>
          </>
        )}
      </div>
    </section>
  );
}
