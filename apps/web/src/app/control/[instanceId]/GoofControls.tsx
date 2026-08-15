"use client";

import { useState } from "react";
import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";

/**
 * Renders whatever a goof currently publishes.
 *
 * This component knows the *kinds* a control can be and nothing else. It has never heard of
 * rerolling a viewer or marking a square, and it must stay that way: the previous build's
 * panel was JSX with one goof's buttons hardcoded into it, which is the same mistake as the
 * closed action union, one layer up.
 */
export function GoofControls({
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

  const groups = new Map<string, ControlDescriptor[]>();
  for (const control of controls) {
    const key = control.group ?? "";
    const list = groups.get(key) ?? [];
    list.push(control);
    groups.set(key, list);
  }

  return (
    <>
      {[...groups].map(([group, list]) => (
        <div key={group} className="control-group">
          {group ? <h3>{group}</h3> : null}
          {list.map((control) => (
            <Control
              key={control.id}
              control={control}
              value={values[control.id]}
              disabled={disabled}
              onDispatch={onDispatch}
              onUpload={onUpload}
            />
          ))}
        </div>
      ))}
    </>
  );
}

function Control({
  control,
  value,
  disabled,
  onDispatch,
  onUpload,
}: {
  control: ControlDescriptor;
  value: ControlValue | undefined;
  disabled: boolean;
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
}) {
  switch (control.kind) {
    case "button":
      return (
        <button
          className={control.variant === "danger" ? "danger" : ""}
          disabled={disabled}
          onClick={() => onDispatch(control.id, null)}
        >
          {control.label}
        </button>
      );

    case "toggle":
      return (
        <label className="row">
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

    case "image":
      return (
        <label className="field">
          <span>{control.label}</span>
          {typeof value === "string" && value ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="preview" src={value} alt="" />
          ) : null}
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

    case "grid":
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
                 * `<gridId>:<cellId>` — an id nobody declared as a descriptor, carrying a
                 * payload. Parameterized controls are the most likely place a "generic"
                 * control system turns out not to be, so this path takes no special case.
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
}

/**
 * Text and number inputs commit on blur or Enter rather than per keystroke. Every dispatch
 * is a round trip that persists a value and can wake a goof handler; sending one per
 * character would be a lot of writes to say "the streamer is still typing".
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
            if (e.key === "Enter") {
              e.currentTarget.blur();
            }
          }}
        />
      )}
    </label>
  );
}
