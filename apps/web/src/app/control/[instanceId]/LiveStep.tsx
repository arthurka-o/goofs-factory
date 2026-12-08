"use client";

import { useEffect, useState } from "react";
import type { ChatMessage } from "@goofs/goof-sdk";
import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";
import type { InstanceSnapshot } from "@goofs/types";
import type { StoredAsset } from "@/lib/asset-types";
import { ChatFeed, ChatHead } from "./ChatFeed";
import { ControlsCard } from "./ControlsCard";

const CHAT_STORAGE_KEY = "goofs:live-chat";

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
  // No choice yet means chat follows the goof: on while it runs. A choice, stored or made
  // here, wins over that.
  const [chatChoice, setChatChoice] = useState<boolean | null>(null);
  const chatOpen = chatChoice ?? running;

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(CHAT_STORAGE_KEY);
      if (stored === "on" || stored === "off") setChatChoice(stored === "on");
    } catch {
      /* storage blocked: the running default stands */
    }
  }, []);

  const toggleChat = () => {
    const next = !chatOpen;
    setChatChoice(next);
    try {
      window.localStorage.setItem(CHAT_STORAGE_KEY, next ? "on" : "off");
    } catch {
      /* storage blocked: the toggle still works for this visit */
    }
  };

  const openPreview = () => {
    window.open(
      `/overlay/${instanceId}/${overlayToken}`,
      `goof-live-${instanceId}`,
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
          onClick={toggleChat}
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
          <ChatFeed messages={messages} empty="Waiting for your channel." />
          <p className="tc-note">Reading your real Twitch channel.</p>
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
