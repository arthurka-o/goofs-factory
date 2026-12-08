"use client";

import { useRef, useState } from "react";
import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";
import type { ChatMode, InstanceSnapshot, VoiceBinding } from "@goofs/types";
import { ActionDeck, settingControls } from "./ActionDeck";
import { Spend } from "./Spend";
import { VoiceBindings, VoiceSummary } from "./Voices";

type CheckTone = "ok" | "warn" | "info";

interface Check {
  tone: CheckTone;
  text: string;
}

/** Pre-flight: the things that must be true before a run, in one column, with one way forward. */
export function ReadyStep({
  snapshot,
  overlayUrl,
  controls,
  values,
  running,
  connected,
  chatMode,
  hasView,
  onRehearse,
  onDispatch,
  onUpload,
  onSaveVoices,
}: {
  snapshot: InstanceSnapshot;
  overlayUrl: string;
  controls: ControlDescriptor[];
  values: Record<string, ControlValue>;
  running: boolean;
  connected: boolean;
  chatMode: ChatMode;
  hasView: boolean;
  onRehearse: () => void;
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
  onSaveVoices: (bindings: Record<string, VoiceBinding>) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const settings = settingControls(controls);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(overlayUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard can be refused outside a secure context; selecting the URL is the fallback.
      input.current?.select();
    }
  };

  const checks: Check[] = [
    connected
      ? { tone: "ok", text: "The panel is connected to the runtime." }
      : {
          tone: "warn",
          text: "The panel is reconnecting. Changes made now may not reach the goof.",
        },
    chatMode === "live"
      ? { tone: "warn", text: "Real Twitch chat is selected. Switch the source in Rehearse." }
      : { tone: "ok", text: "Chat is simulated: nothing you send here reaches your channel." },
    snapshot.tts.configured
      ? { tone: "ok", text: "Speech is configured." }
      : { tone: "warn", text: "No speech credentials: voice lines will run silent." },
    hasView
      ? { tone: "ok", text: "The overlay draws a picture." }
      : { tone: "info", text: "Audio-only goof: the preview is a sound strip, not a picture." },
  ];

  return (
    <section className="step-panel" aria-labelledby="ready-heading">
      <div className="step-head">
        <div>
          <h2 id="ready-heading">Before you run it</h2>
          <p className="muted">Overlay, voices and settings. Nothing is on air yet.</p>
        </div>
      </div>

      <div className="ready-grid">
        <section className="ready-card" id="ready-card-overlay" aria-labelledby="ready-overlay">
          <h3 id="ready-overlay">
            <span className="ready-num" aria-hidden>1</span> Overlay in OBS
          </h3>
          <div className="obs-url">
            <input
              ref={input}
              readOnly
              value={overlayUrl}
              aria-label="OBS browser source URL"
              onFocus={(event) => event.currentTarget.select()}
            />
            <button type="button" onClick={() => void copy()}>
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <p className="muted">
            Add it as a Browser Source, and tick &ldquo;Control audio via OBS&rdquo; so speech
            plays without a click.
          </p>
        </section>

        <section className="ready-card" id="ready-card-voices" aria-labelledby="ready-voices">
          <h3 id="ready-voices">
            <span className="ready-num" aria-hidden>2</span> Voices
          </h3>
          <VoiceSummary snapshot={snapshot} />
          <details className="ready-details">
            <summary>Bind voices</summary>
            <div className="voice-editor">
              <VoiceBindings
                bindings={snapshot.instance.voiceBindings}
                requested={snapshot.requestedVoices}
                providers={snapshot.tts.providers}
                defaultProvider={snapshot.tts.defaultProvider}
                onSave={onSaveVoices}
              />
            </div>
          </details>
        </section>

        <section className="ready-card" id="ready-card-settings" aria-labelledby="ready-settings">
          <h3 id="ready-settings">
            <span className="ready-num" aria-hidden>3</span> Goof settings
          </h3>
          {settings.length > 0 ? (
            <ActionDeck
              controls={settings}
              values={values}
              disabled={!running}
              onDispatch={onDispatch}
              onUpload={onUpload}
            />
          ) : (
            <p className="muted">This goof declares no settings of its own.</p>
          )}
          {running ? null : (
            <p className="muted">Settings unlock once the goof is running.</p>
          )}
        </section>

        <section className="ready-card" aria-labelledby="ready-checks">
          <h3 id="ready-checks">Worth knowing</h3>
          <ul className="check-list">
            {checks.map((check) => (
              <li key={check.text} className={`check check-${check.tone}`}>
                <span className="check-dot" aria-hidden />
                <span>{check.text}</span>
              </li>
            ))}
          </ul>
          <details className="ready-details" id="ready-spend">
            <summary>Spend so far</summary>
            <div className="details-body">
              <Spend usage={snapshot.usage} />
            </div>
          </details>
        </section>
      </div>

      <div className="step-foot">
        <button type="button" className="primary step-cta" onClick={onRehearse}>
          Rehearse <span aria-hidden>→</span>
        </button>
        <p className="muted">
          {chatMode === "live"
            ? "Opens the test stage with your real chat."
            : "Opens the test stage with simulated chat."}
        </p>
      </div>
    </section>
  );
}
