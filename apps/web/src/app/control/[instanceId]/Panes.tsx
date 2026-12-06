"use client";

import { useState } from "react";
import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";
import type {
  InstanceSnapshot,
  InstanceUsage,
  PlatformAction,
  TtsProviderInfo,
  VoiceBinding,
} from "@goofs/types";
import { ActionDeck, settingControls } from "./ActionDeck";
import { G } from "./guide/Guide";

/**
 * The two drawers that are not Revise: Setup and Developer.
 *
 * Both used to be disclosures at the foot of the rail. They are config and debug — neither is
 * a monitoring surface — so in a panel whose job is "what is on my stream right now" they open
 * on request and are closed the rest of the time. Setup is the set-once things; Developer is
 * raw output. The panel stays generic: every field here is either platform-owned (the OBS
 * link, voices, spend) or a control the goof itself declared.
 */

/** One line of the goof's log, as it arrives over the socket. */
export interface LogLine {
  level: string;
  message: string;
  at: string;
}

export function SetupPane({
  snapshot,
  overlayUrl,
  controls,
  values,
  running,
  onPlatform,
  onDispatch,
  onUpload,
}: {
  snapshot: InstanceSnapshot;
  overlayUrl: string;
  controls: ControlDescriptor[];
  values: Record<string, ControlValue>;
  running: boolean;
  onPlatform: (action: PlatformAction) => void;
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
}) {
  // What the goof did not claim for the desk: valued controls it left ungrouped. Anything
  // it grouped is an operating surface and belongs beside the board, not in here.
  const settings = settingControls(controls);

  return (
    <>
      <G id="obs" as="section" className="rail-sec">
        <h3>OBS Browser Source</h3>
        <input readOnly value={overlayUrl} onFocus={(e) => e.currentTarget.select()} />
        <p className="muted">
          Add as a Browser Source. Tick &ldquo;Control audio via OBS&rdquo; so speech plays
          without a click.
        </p>
      </G>

      {/* Split from Voices on purpose: "can this platform speak at all" and "which role gets
          which voice" fail independently, and the first one currently does. */}
      <G id="speech" as="section" className="rail-sec">
        <h3>Speech</h3>
        <p className="muted">
          {snapshot.tts.configured
            ? `${snapshot.tts.providers.length} vendor${
                snapshot.tts.providers.length === 1 ? "" : "s"
              } reachable: ${snapshot.tts.providers.map((p) => p.name).join(", ")}. A voice with
               no vendor of its own uses ${snapshot.tts.defaultProvider}.`
            : `No speech credentials configured — lines run silently (${snapshot.tts.defaultProvider}).`}
        </p>
      </G>

      <G id="voices" as="section" className="rail-sec">
        <h3>Voices</h3>
        <VoiceBindings
          bindings={snapshot.instance.voiceBindings}
          requested={snapshot.requestedVoices}
          providers={snapshot.tts.providers}
          defaultProvider={snapshot.tts.defaultProvider}
          onSave={(bindings) => onPlatform({ type: "setVoiceBindings", bindings })}
        />
      </G>

      {/* Transparency is a stated product requirement, not a diagnostic — the compact readout
          in the status bar is the glance; this is the breakdown, with the vendor named because
          it is what makes the numbers mean anything. Raw quantities, because the token rates
          do not exist yet and a made-up number here would be worse than an honest one. */}
      <G id="spend" as="section" className="rail-sec">
        <h3>Spend</h3>
        <Spend usage={snapshot.usage} />
      </G>

      {settings.length > 0 ? (
        <section className="rail-sec">
          <h3>Goof settings</h3>
          <ActionDeck
            controls={settings}
            values={values}
            disabled={!running}
            onDispatch={onDispatch}
            onUpload={onUpload}
          />
        </section>
      ) : null}

      <G id="reset" as="section" className="rail-sec">
        <h3>Danger zone</h3>
        <button className="danger wide" onClick={() => onPlatform({ type: "resetState" })}>
          Reset goof state
        </button>
        <p className="muted">
          Clears everything this goof has accumulated. Your settings are kept.
        </p>
      </G>
    </>
  );
}

export function DevPane({
  snapshot,
  goofState,
  logs,
}: {
  snapshot: InstanceSnapshot;
  goofState: unknown;
  logs: LogLine[];
}) {
  return (
    <>
      {/* The version is the throttle made visible: hold a control down and it climbs in steps,
          not per event. */}
      <G id="events" as="section" className="rail-sec">
        <h3>Live updates</h3>
        <p className="muted">
          State version <strong>{snapshot.state.version}</strong> · pushed over the socket,
          coalesced to about frame rate.
        </p>
      </G>

      <G id="log" as="section" className="rail-sec">
        <h3>Log</h3>
        {logs.length === 0 ? (
          <p className="muted">Nothing logged yet.</p>
        ) : (
          <ul className="logs">
            {logs.map((line, i) => (
              <li key={`${line.at}-${i}`} className={line.level}>
                {line.message}
              </li>
            ))}
          </ul>
        )}
      </G>

      <G id="state" as="section" className="rail-sec">
        <h3>Goof state · opaque to the platform</h3>
        <pre>{JSON.stringify(goofState, null, 2)}</pre>
      </G>
    </>
  );
}

/* --------------------------------------------------------------------------------------- */

/**
 * The status-bar glance at what this instance has spent, in the units vendors bill on.
 *
 * Deliberately not money and not goof tokens: the conversion rates are an open question, and a
 * placeholder currency figure on a streamer's screen would be believed. An unpriced character
 * count is visibly a raw quantity. The breakdown, with vendors, is in the Setup drawer.
 */
export function SpendTally({ usage }: { usage: InstanceUsage }) {
  if (usage.tts.calls === 0 && usage.llm.calls === 0) return null;

  const parts: string[] = [];
  if (usage.tts.calls > 0) parts.push(`${compact(usage.tts.characters)} ch`);
  if (usage.llm.calls > 0)
    parts.push(`${compact(usage.llm.inputTokens + usage.llm.outputTokens)} tok`);

  return (
    <span
      className="tally-spend"
      title={`Metered spend — ${parts.join(", ")} via ${usage.providers.join(
        ", "
      )}. Full breakdown in Setup.`}
    >
      {parts.join(" · ")}
    </span>
  );
}

function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

function plural(n: number, noun: string): string {
  return `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
}

function Spend({ usage }: { usage: InstanceUsage }) {
  const nothing = usage.tts.calls === 0 && usage.llm.calls === 0;

  if (nothing) {
    return <p className="muted">Nothing metered yet. Speech and LLM calls are counted here.</p>;
  }

  return (
    <>
      <dl className="spend">
        {usage.tts.calls > 0 ? (
          <>
            <dt>Speech</dt>
            <dd>
              {usage.tts.characters.toLocaleString()} characters over{" "}
              {plural(usage.tts.calls, "line")}
            </dd>
          </>
        ) : null}
        {usage.llm.calls > 0 ? (
          <>
            <dt>LLM</dt>
            <dd>
              {usage.llm.inputTokens.toLocaleString()} in ·{" "}
              {usage.llm.outputTokens.toLocaleString()} out over{" "}
              {plural(usage.llm.calls, "call")}
            </dd>
          </>
        ) : null}
      </dl>
      <p className="muted">
        Via {usage.providers.join(", ")}. Counted per call since this goof was installed.
      </p>
    </>
  );
}

/**
 * Alias -> provider voice id. Aliases a goof has actually asked for are offered as one-click
 * additions, because otherwise a streamer has no way to discover what a generated goof decided
 * to call its voices.
 */
function VoiceBindings({
  bindings,
  requested,
  providers,
  defaultProvider,
  onSave,
}: {
  bindings: Record<string, VoiceBinding>;
  requested: string[];
  providers: TtsProviderInfo[];
  defaultProvider: string;
  onSave: (bindings: Record<string, VoiceBinding>) => void;
}) {
  type Row = [string, VoiceBinding];
  const [rows, setRows] = useState<Row[]>(Object.entries(bindings));

  const unbound = requested.filter((alias) => !rows.some(([name]) => name === alias));

  const commit = (next: Row[]) => {
    setRows(next);
    onSave(Object.fromEntries(next.filter(([alias]) => alias.trim() !== "")));
  };

  const edit = (index: number, patch: Partial<VoiceBinding> | { alias: string }) =>
    setRows(
      rows.map((row, i) => {
        if (i !== index) return row;
        const [alias, binding] = row;
        return "alias" in patch
          ? [patch.alias, binding]
          : [alias, { ...binding, ...patch }];
      })
    );

  const blank = (alias: string): Row => [alias, { provider: defaultProvider, voiceId: "" }];

  return (
    <>
      {rows.map(([alias, binding], index) => (
        <div className="voice-row" key={index}>
          <input
            value={alias}
            placeholder="role, e.g. narrator"
            onChange={(e) => edit(index, { alias: e.target.value })}
            onBlur={() => commit(rows)}
          />
          {/* The vendor sits on the binding, not on the deployment: a cheap voice for filler
              and an expensive one for the punchline is a judgement per role, and it is the
              only place a streamer can make it. */}
          <select
            value={binding.provider}
            aria-label={`Vendor for ${alias || "this role"}`}
            onChange={(e) => {
              // Voice ids are vendor-specific, so carrying one across a vendor change would
              // send a name the new vendor has never heard of. Cleared to its default instead.
              const next = rows.map((row, i): Row =>
                i === index ? [row[0], { provider: e.target.value, voiceId: "" }] : row
              );
              commit(next);
            }}
          >
            {providers.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
            {/* A vendor whose credentials went away still has to be visible, or the row would
                silently redraw as some other vendor the streamer never chose. */}
            {providers.some((p) => p.name === binding.provider) ? null : (
              <option value={binding.provider}>{binding.provider} (unreachable)</option>
            )}
          </select>
          <input
            value={binding.voiceId}
            placeholder={
              providers.find((p) => p.name === binding.provider)?.defaultVoiceId ?? "voice id"
            }
            onChange={(e) => edit(index, { voiceId: e.target.value })}
            onBlur={() => commit(rows)}
          />
          <button
            className="danger"
            aria-label={`Remove ${alias || "binding"}`}
            onClick={() => commit(rows.filter((_, i) => i !== index))}
          >
            ×
          </button>
        </div>
      ))}

      <div className="row">
        <button onClick={() => setRows([...rows, blank("")])}>Add voice</button>
        {unbound.map((alias) => (
          <button key={alias} onClick={() => setRows([...rows, blank(alias)])}>
            + {alias}
          </button>
        ))}
      </div>

      {rows.length === 0 && unbound.length === 0 ? (
        <p className="muted">
          No roles requested yet. They appear here once the goof actually asks to speak.
        </p>
      ) : (
        <p className="muted">
          Leave a voice id empty to use that vendor&rsquo;s default voice.
        </p>
      )}
    </>
  );
}
