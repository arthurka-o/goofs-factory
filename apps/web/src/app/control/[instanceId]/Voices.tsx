"use client";

import { useState } from "react";
import type { InstanceSnapshot, TtsProviderInfo, VoiceBinding } from "@goofs/types";
import { ConfirmDialog } from "@/app/_components/ConfirmDialog";

/** The glance version: what speaks, in whose voice, and what is still waiting for one. */
export function VoiceSummary({ snapshot }: { snapshot: InstanceSnapshot }) {
  const bindings = Object.entries(snapshot.instance.voiceBindings);
  const unbound = snapshot.requestedVoices.filter(
    (alias) => !bindings.some(([name]) => name === alias)
  );

  return (
    <>
      <p className="muted">
        {snapshot.tts.configured
          ? `${snapshot.tts.providers.length} vendor${
              snapshot.tts.providers.length === 1 ? "" : "s"
            } reachable: ${snapshot.tts.providers.map((p) => p.name).join(", ")}. Default ${snapshot.tts.defaultProvider}.`
          : `No speech credentials configured — lines run silently (${snapshot.tts.defaultProvider}).`}
      </p>

      {bindings.length > 0 ? (
        <ul className="voice-summary">
          {bindings.map(([alias, binding]) => (
            <li key={alias}>
              <strong>{alias}</strong>
              <span className="muted">
                {binding.provider} · {binding.voiceId || "default voice"}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No voices bound yet.</p>
      )}

      {unbound.length > 0 ? (
        <p className="warn-line">
          Waiting on a voice: {unbound.join(", ")}. The goof falls back to the default.
        </p>
      ) : null}
    </>
  );
}

export function VoiceBindings({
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
        return "alias" in patch ? [patch.alias, binding] : [alias, { ...binding, ...patch }];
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
