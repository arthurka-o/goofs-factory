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
import { ConfirmDialog } from "@/app/_components/ConfirmDialog";
import { ActionDeck, settingControls } from "./ActionDeck";
import { G } from "./guide/Guide";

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
  const [confirmReset, setConfirmReset] = useState(false);

  return (
    <>
      <G id="obs" as="section" className="rail-sec">
        <h3>OBS Browser Source</h3>
        <input readOnly value={overlayUrl} aria-label="OBS browser source URL" onFocus={(e) => e.currentTarget.select()} />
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

      {/* These are raw metered quantities, not money: token rates are undefined, so no cost figure is shown. */}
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
        <button className="danger wide" onClick={() => setConfirmReset(true)}>
          Reset goof state
        </button>
        <p className="muted">
          Clears everything this goof has accumulated. Your settings are kept.
        </p>
      </G>

      <ConfirmDialog
        open={confirmReset}
        title={`Reset ${snapshot.definition.name}'s state?`}
        confirmLabel="Reset state"
        onCancel={() => setConfirmReset(false)}
        onConfirm={() => {
          setConfirmReset(false);
          onPlatform({ type: "resetState" });
        }}
      >
        <p>
          Everything {snapshot.definition.name} has accumulated so far is cleared. Its settings,
          voices and version are kept.
        </p>
        <p>This is the way back when it gets stuck mid-show, so it works while it is running.</p>
      </ConfirmDialog>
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

/* Counts are raw quantities, not money — conversion rates are undefined and a placeholder currency figure would be believed. */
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
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ index: number; alias: string } | null>(null);

  const unbound = requested.filter((alias) => !rows.some(([name]) => name === alias));

  const commit = (next: Row[]) => {
    // Two roles with one name would silently collapse into one, so the clash is refused.
    const names = next.map(([alias]) => alias.trim()).filter((alias) => alias !== "");
    const clash = names.find((alias, index) => names.indexOf(alias) !== index);
    if (clash) {
      setError(`Two roles are called “${clash}”. Give each one its own name.`);
      return;
    }
    setError(null);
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
            aria-label={`Role name for ${alias || "this binding"}`}
            onChange={(e) => edit(index, { alias: e.target.value })}
            onBlur={() => commit(rows)}
          />
          {/* Vendor is chosen per role binding, not per deployment; different roles may use different vendors. */}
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
            aria-label={`Voice id for ${alias || "this role"}`}
            onChange={(e) => edit(index, { voiceId: e.target.value })}
            onBlur={() => commit(rows)}
          />
          <button
            className="danger"
            aria-label={`Remove ${alias || "binding"}`}
            onClick={() => setRemoving({ index, alias })}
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

      {error ? <p className="form-error" role="alert">{error}</p> : null}

      {rows.length === 0 && unbound.length === 0 ? (
        <p className="muted">
          No roles requested yet. They appear here once the goof actually asks to speak.
        </p>
      ) : (
        <p className="muted">
          Leave a voice id empty to use that vendor&rsquo;s default voice.
        </p>
      )}

      <ConfirmDialog
        open={removing !== null}
        title="Remove this voice binding?"
        confirmLabel="Remove"
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) commit(rows.filter((_, i) => i !== removing.index));
          setRemoving(null);
        }}
      >
        <p>
          {removing?.alias ? `“${removing.alias}”` : "This role"} stops speaking in the voice you
          picked for it. The goof asks for the role again and you can bind it to something else.
        </p>
      </ConfirmDialog>
    </>
  );
}
