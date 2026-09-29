"use client";

import { useState } from "react";
import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";
import type { StoredAsset } from "@/lib/asset-types";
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
  return (
    control.kind === "button" || control.kind === "image" || control.kind === "audio"
  );
}

/**
 * A goof saying "keep these together" — the only placement signal in the contract.
 *
 * Placement used to be derived from kind alone: valued controls were assumed to be config and
 * went to the rail. That is wrong for controls that *operate* the goof, and bingo's square
 * editor is the case that proved it — a text field that renames a square is not a setting, and
 * it ended up a tab away from the board it edits. Only the goof knows which of its valued
 * controls are config, so the goof is what says. A named group is that statement, and it lands
 * on the desk next to whatever else it was declared with.
 */
function isGrouped(control: ControlDescriptor): boolean {
  return typeof control.group === "string" && control.group !== "";
}

/**
 * The rail half, defined once. Everything else is the desk.
 *
 * Stated as one predicate and its negation on purpose: written as two hand-maintained lists, an
 * eighth control kind lands in both halves and renders twice — or in neither and silently
 * disappears. Here it can only ever land on one side.
 */
function belongsInRail(control: ControlDescriptor): boolean {
  return !isGrouped(control) && !isAction(control) && control.kind !== "grid";
}

export function deskControls(controls: ControlDescriptor[]): ControlDescriptor[] {
  return controls.filter((c) => !belongsInRail(c));
}

export function settingControls(controls: ControlDescriptor[]): ControlDescriptor[] {
  return controls.filter(belongsInRail);
}

/**
 * Exported so the panel's hotkey handler and the rendered tiles derive their numbering from
 * one place — otherwise pressing `2` and clicking the second tile could drift apart. Numbering
 * follows declaration order across every group, so moving a control into a group does not
 * renumber the deck.
 */
export function deckActions(controls: ControlDescriptor[]): ControlDescriptor[] {
  return controls.filter(isAction);
}

interface ControlBlock {
  /** Null for the ungrouped block, which carries no heading. */
  name: string | null;
  items: ControlDescriptor[];
}

/** Groups in first-declared order, with the ungrouped block first. */
function blocksOf(controls: ControlDescriptor[]): ControlBlock[] {
  const blocks: ControlBlock[] = [{ name: null, items: [] }];

  for (const control of controls) {
    const name = isGrouped(control) ? (control.group as string) : null;
    let block = blocks.find((b) => b.name === name);
    if (!block) {
      block = { name, items: [] };
      blocks.push(block);
    }
    block.items.push(control);
  }

  return blocks.filter((b) => b.items.length > 0);
}

export function ActionDeck({
  controls,
  values,
  disabled,
  onDispatch,
  onUpload,
  audioAssets = [],
  imageAssets = [],
}: {
  controls: ControlDescriptor[];
  values: Record<string, ControlValue>;
  disabled: boolean;
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
  /** The streamer's audio library, for the picker on an `audio` control. */
  audioAssets?: StoredAsset[];
  /** Their image library, for the picker on an `image` control. Same endpoint, other kind. */
  imageAssets?: StoredAsset[];
}) {
  if (controls.length === 0) {
    return (
      <p className="muted">
        This goof hasn&apos;t published any controls yet. Starting it will declare them.
      </p>
    );
  }

  const hotkeys = new Map(deckActions(controls).map((c, i) => [c.id, i + 1]));

  return (
    <>
      {blocksOf(controls).map((block) => (
        <div className="deck-block" key={block.name ?? "__ungrouped"}>
          {block.name ? <h3 className="deck-group">{block.name}</h3> : null}
          <Block
            controls={block.items}
            hotkeys={hotkeys}
            values={values}
            disabled={disabled}
            onDispatch={onDispatch}
            onUpload={onUpload}
            audioAssets={audioAssets}
            imageAssets={imageAssets}
          />
        </div>
      ))}
    </>
  );
}

/** One block's controls, in the deck's three shapes: tiles, boards, then fields. */
function Block({
  controls,
  hotkeys,
  values,
  disabled,
  onDispatch,
  onUpload,
  audioAssets,
  imageAssets,
}: {
  controls: ControlDescriptor[];
  hotkeys: Map<string, number>;
  values: Record<string, ControlValue>;
  disabled: boolean;
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
  audioAssets: StoredAsset[];
  imageAssets: StoredAsset[];
}) {
  const actions = controls.filter(isAction);
  const boards = controls.filter((c) => c.kind === "grid");
  const fields = controls.filter((c) => !isAction(c) && c.kind !== "grid");

  return (
    <>
      {actions.length > 0 ? (
        <G id="deck" className="deck">
          {actions.map((control) => (
            <ActionTile
              key={control.id}
              control={control}
              hotkey={hotkeys.get(control.id) ?? 0}
              value={values[control.id]}
              disabled={disabled}
              onDispatch={onDispatch}
              onUpload={onUpload}
              audioAssets={audioAssets}
              imageAssets={imageAssets}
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
  audioAssets,
  imageAssets,
}: {
  control: ControlDescriptor;
  hotkey: number;
  value: ControlValue | undefined;
  disabled: boolean;
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
  audioAssets: StoredAsset[];
  imageAssets: StoredAsset[];
}) {
  if (control.kind === "audio") {
    return (
      <AudioTile
        control={control}
        hotkey={hotkey}
        value={typeof value === "string" ? value : ""}
        disabled={disabled}
        assets={audioAssets}
        onDispatch={onDispatch}
        onUpload={onUpload}
      />
    );
  }

  if (control.kind === "image") {
    return (
      <ImageTile
        control={control}
        value={typeof value === "string" ? value : ""}
        disabled={disabled}
        assets={imageAssets}
        onDispatch={onDispatch}
        onUpload={onUpload}
      />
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
      {hotkey >= 1 && hotkey <= 9 ? <span className="tile-key">{hotkey}</span> : null}
      <span className="tile-label">{control.label}</span>
    </button>
  );
}

/**
 * An audio pad: press to play, plus an inline picker to assign the clip.
 *
 * Assigning and firing are the same dispatch — sending the clip URL as the control value both
 * stores it and plays it, and the platform plays it on every subsequent press. The picker
 * lists the streamer's audio library; uploading adds to it. No goof code is involved in any of
 * this; see `AudioControl` in the SDK.
 */
function AudioTile({
  control,
  hotkey,
  value,
  disabled,
  assets,
  onDispatch,
  onUpload,
}: {
  control: ControlDescriptor;
  hotkey: number;
  value: string;
  disabled: boolean;
  assets: StoredAsset[];
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
}) {
  const [busy, setBusy] = useState(false);
  const assigned = value !== "";
  const currentName = assets.find((a) => a.url === value)?.name;

  return (
    <div className={disabled ? "tile tile-audio tile-off" : "tile tile-audio"}>
      <button
        type="button"
        className="tile-audio-fire"
        disabled={disabled || !assigned}
        onClick={() => onDispatch(control.id, value)}
      >
        {hotkey >= 1 && hotkey <= 9 ? <span className="tile-key">{hotkey}</span> : null}
        <span className="tile-label">{control.label}</span>
        <span className="tile-sub">
          {assigned ? `▶ ${currentName ?? "Play"}` : "No clip yet"}
        </span>
      </button>

      <div className="tile-audio-pick">
        <select
          value={assigned && assets.some((a) => a.url === value) ? value : ""}
          disabled={disabled || busy}
          onChange={(e) => {
            if (e.target.value) onDispatch(control.id, e.target.value);
          }}
        >
          <option value="">{assets.length ? "Choose a sound…" : "No sounds uploaded"}</option>
          {assets.map((asset) => (
            <option key={asset.id} value={asset.url}>
              {asset.name}
            </option>
          ))}
        </select>
        <label className="tile-audio-upload">
          {busy ? "Uploading…" : "Upload"}
          <input
            type="file"
            accept="audio/*"
            disabled={disabled || busy}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setBusy(true);
              try {
                const url = await onUpload(file);
                if (url) onDispatch(control.id, url);
              } finally {
                setBusy(false);
                e.target.value = "";
              }
            }}
          />
        </label>
      </div>
    </div>
  );
}

/**
 * An image slot: a heading, a preview of what is assigned, and the same picker an audio pad
 * has.
 *
 * **No fire button, unlike the audio pad.** An `image` control is a slot the streamer fills,
 * not something they trigger — the goof decides when to show it, and pressing the control
 * only changes which picture is in the slot. Giving it a big clicky face would promise an
 * action that is not one.
 *
 * The preview is the reason this is worth more than a file input. A slot that says "Replace
 * image" tells the streamer nothing about what is currently in it, and on a panel with two
 * image slots the only way to tell them apart is to open both dropdowns.
 */
function ImageTile({
  control,
  value,
  disabled,
  assets,
  onDispatch,
  onUpload,
}: {
  control: ControlDescriptor;
  value: string;
  disabled: boolean;
  assets: StoredAsset[];
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
}) {
  const [busy, setBusy] = useState(false);
  const assigned = value !== "";
  // Only preview a URL the library still knows about. A persisted value pointing at a deleted
  // asset would otherwise render as a broken image the streamer cannot clear from the panel.
  const known = assets.find((a) => a.url === value);

  return (
    <div className={disabled ? "tile tile-image tile-off" : "tile tile-image"}>
      <div className="tile-image-head">
        <span className="tile-label">{control.label}</span>
        {assigned ? (
          known ? (
            <img className="tile-image-preview" src={value} alt="" />
          ) : (
            <span className="tile-sub">Assigned, but not in your library</span>
          )
        ) : (
          <span className="tile-sub">No picture yet</span>
        )}
      </div>

      <div className="tile-image-pick">
        <select
          value={known ? value : ""}
          disabled={disabled || busy}
          onChange={(e) => {
            if (e.target.value) onDispatch(control.id, e.target.value);
          }}
        >
          <option value="">{assets.length ? "Choose a picture…" : "No pictures uploaded"}</option>
          {assets.map((asset) => (
            <option key={asset.id} value={asset.url}>
              {asset.name}
            </option>
          ))}
        </select>
        <label className="tile-image-upload">
          {busy ? "Uploading…" : "Upload"}
          <input
            type="file"
            accept="image/*"
            disabled={disabled || busy}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setBusy(true);
              try {
                const url = await onUpload(file);
                if (url) onDispatch(control.id, url);
              } finally {
                setBusy(false);
                e.target.value = "";
              }
            }}
          />
        </label>
      </div>
    </div>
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
          // Keyed by the persisted value so a value the *goof* wrote lands in the field. A
          // goof rewrites its own controls (bingo pushes the board back into the textarea
          // after a shuffle), and an uncontrolled draft would otherwise sit there stale.
          // Safe mid-typing: the value only moves on commit, never per keystroke.
          key={String(value)}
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
          key={String(value)}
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
          // Sized to what it holds: a bingo board is 25 lines and can be 64, and a 3-row box
          // makes editing it a scrolling exercise. Capped so it cannot swallow the desk.
          rows={Math.min(Math.max(draft.split("\n").length, 3), 18)}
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
