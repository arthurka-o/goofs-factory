"use client";

import { useState } from "react";
import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";
import { G } from "./guide/Guide";

/**
 * Renders whatever a goof currently publishes.
 *
 * This component knows the *kinds* a control can be and nothing else. It has never heard of
 * rerolling a viewer or marking a square, and it must stay that way: the previous build's panel
 * was JSX with one goof's buttons hardcoded into it, which is the same mistake as the closed
 * action union, one layer up.
 *
 * What changed from the first version is only presentation. Actions are large targets with
 * hotkeys because a streamer operates this *while playing* — often through a Stream Deck — and
 * a row of small form buttons is the wrong shape for that. The declaration contract underneath
 * is untouched.
 */

/** Kinds that fire something. These get deck tiles and hotkeys, in declaration order. */
function isAction(control: ControlDescriptor): boolean {
  return control.kind === "button" || control.kind === "image";
}

/** Kinds that hold a value you set and leave alone. Everything else operates the goof. */
function isSetting(control: ControlDescriptor): boolean {
  return !isAction(control) && control.kind !== "grid";
}

/**
 * Exported so the panel's hotkey handler and the rendered tiles derive their numbering from
 * one place — otherwise pressing `2` and clicking the second tile could drift apart.
 */
export function deckActions(controls: ControlDescriptor[]): ControlDescriptor[] {
  return controls.filter(isAction);
}

/**
 * The desk/rail split, defined once as complements.
 *
 * Stated as one predicate and its negation on purpose: written as two hand-maintained kind
 * lists, an eighth control kind lands in both halves and renders twice — or in neither and
 * silently disappears. Here it can only ever land on one side.
 */
export function deskControls(controls: ControlDescriptor[]): ControlDescriptor[] {
  return controls.filter((c) => !isSetting(c));
}

export function settingControls(controls: ControlDescriptor[]): ControlDescriptor[] {
  return controls.filter(isSetting);
}

export function ActionDeck({
  controls,
  values,
  disabled,
  onDispatch,
  onUpload,
}: {
  controls: ControlDescriptor[];
  values: Record<string, ControlValue>;
  disabled: boolean;
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
}) {
  if (controls.length === 0) {
    return (
      <p className="muted">
        This goof hasn&apos;t published any controls yet. Starting it will declare them.
      </p>
    );
  }

  const actions = deckActions(controls);
  const boards = controls.filter((c) => c.kind === "grid");
  const fields = settingControls(controls);

  return (
    <>
      {actions.length > 0 ? (
        <G id="deck" className="deck">
          {actions.map((control, index) => (
            <ActionTile
              key={control.id}
              control={control}
              hotkey={index + 1}
              value={values[control.id]}
              disabled={disabled}
              onDispatch={onDispatch}
              onUpload={onUpload}
            />
          ))}
        </G>
      ) : null}

      {boards.map((control) => (
        <G id="board" key={control.id} className="board-wrap">
          <Board control={control} disabled={disabled} onDispatch={onDispatch} />
        </G>
      ))}

      {fields.length > 0 ? (
        <G id="fields" className="deck-fields">
          {fields.map((control) => (
            <Field
              key={control.id}
              control={control}
              value={values[control.id]}
              disabled={disabled}
              onDispatch={onDispatch}
            />
          ))}
        </G>
      ) : null}
    </>
  );
}

function ActionTile({
  control,
  hotkey,
  value,
  disabled,
  onDispatch,
  onUpload,
}: {
  control: ControlDescriptor;
  hotkey: number;
  value: ControlValue | undefined;
  disabled: boolean;
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
}) {
  if (control.kind === "image") {
    const has = typeof value === "string" && value !== "";
    return (
      // No key badge: image controls keep their slot in the numbering but are skipped by the
      // hotkey handler, so showing one would promise a keystroke that does nothing.
      <label className={disabled ? "tile tile-file tile-off" : "tile tile-file"}>
        <span className="tile-label">{control.label}</span>
        <span className="tile-sub">{has ? "Replace image" : "Upload image"}</span>
        <input
          type="file"
          accept="image/*"
          disabled={disabled}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const url = await onUpload(file);
            if (url) onDispatch(control.id, url);
          }}
        />
      </label>
    );
  }

  const danger = control.kind === "button" && control.variant === "danger";

  return (
    <button
      type="button"
      className={danger ? "tile tile-danger" : "tile"}
      disabled={disabled}
      onClick={() => onDispatch(control.id, null)}
    >
      {hotkey <= 9 ? <span className="tile-key">{hotkey}</span> : null}
      <span className="tile-label">{control.label}</span>
    </button>
  );
}

function Board({
  control,
  disabled,
  onDispatch,
}: {
  control: ControlDescriptor & { kind: "grid" };
  disabled: boolean;
  onDispatch: (controlId: string, value: ControlValue) => void;
}) {
  return (
    <div className="field">
      <span>{control.label}</span>
      <div
        className="grid"
        style={{ gridTemplateColumns: `repeat(${control.cols}, minmax(0, 1fr))` }}
      >
        {control.cells.map((cell) => (
          <button
            key={cell.id}
            type="button"
            disabled={disabled}
            className={cell.state === "marked" ? "cell marked" : "cell"}
            /**
             * `<gridId>:<cellId>` — an id nobody declared as a descriptor, carrying a payload.
             * Parameterized controls are the most likely place a "generic" control system turns
             * out not to be, so this path takes no special case.
             */
            onClick={() => onDispatch(`${control.id}:${cell.id}`, cell.id)}
          >
            {cell.label ?? cell.id}
          </button>
        ))}
      </div>
    </div>
  );
}

function Field({
  control,
  value,
  disabled,
  onDispatch,
}: {
  control: ControlDescriptor;
  value: ControlValue | undefined;
  disabled: boolean;
  onDispatch: (controlId: string, value: ControlValue) => void;
}) {
  switch (control.kind) {
    case "toggle":
      return (
        <label className="switch-row">
          <input
            type="checkbox"
            disabled={disabled}
            checked={value === true}
            onChange={(e) => onDispatch(control.id, e.target.checked)}
          />
          <span>{control.label}</span>
        </label>
      );

    case "select":
      return (
        <label className="field">
          <span>{control.label}</span>
          <select
            disabled={disabled}
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onDispatch(control.id, e.target.value)}
          >
            <option value="">—</option>
            {control.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      );

    case "number":
      return (
        <CommittedField
          label={control.label}
          disabled={disabled}
          initial={typeof value === "number" ? String(value) : ""}
          type="number"
          min={control.min}
          max={control.max}
          step={control.step}
          onCommit={(next) => onDispatch(control.id, next === "" ? null : Number(next))}
        />
      );

    case "text":
      return (
        <CommittedField
          label={control.label}
          disabled={disabled}
          initial={typeof value === "string" ? value : ""}
          placeholder={control.placeholder}
          multiline={control.multiline}
          onCommit={(next) => onDispatch(control.id, next)}
        />
      );

    default:
      return null;
  }
}

/**
 * Text and number inputs commit on blur or Enter rather than per keystroke. Every dispatch is a
 * round trip that persists a value and can wake a goof handler; sending one per character would
 * be a lot of writes to say "the streamer is still typing".
 */
function CommittedField({
  label,
  initial,
  disabled,
  placeholder,
  multiline,
  type = "text",
  min,
  max,
  step,
  onCommit,
}: {
  label: string;
  initial: string;
  disabled: boolean;
  placeholder?: string;
  multiline?: boolean;
  type?: string;
  min?: number;
  max?: number;
  step?: number;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(initial);

  const commit = () => {
    if (draft !== initial) onCommit(draft);
  };

  return (
    <label className="field">
      <span>{label}</span>
      {multiline ? (
        <textarea
          rows={3}
          value={draft}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
        />
      ) : (
        <input
          type={type}
          value={draft}
          disabled={disabled}
          placeholder={placeholder}
          min={min}
          max={max}
          step={step}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
      )}
    </label>
  );
}
