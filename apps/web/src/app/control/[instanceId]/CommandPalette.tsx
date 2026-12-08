"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { groupCommands, type PaletteCommand } from "./paletteSearch";

/** A native modal dialog: the focus trap, Escape and the inert page come from the platform. */
export function CommandPalette({
  open,
  commands,
  recentIds,
  onRun,
  onClose,
}: {
  open: boolean;
  commands: PaletteCommand[];
  recentIds: string[];
  onRun: (command: PaletteCommand) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const idPrefix = useId();
  const confirmTitleId = useId();
  const confirmBodyId = useId();
  const optionId = (id: string) => `${idPrefix}-${id}`;

  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // The confirm holds the command's id, not the object: a resync may rebuild the list while the
  // question is up, and the answer must run the command as it is now.
  const [pendingId, setPendingId] = useState<string | null>(null);
  const pending = pendingId ? (commands.find((command) => command.id === pendingId) ?? null) : null;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setQuery("");
      setActive(0);
      setPendingId(null);
      dialog.showModal();
      inputRef.current?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (pending) cancelRef.current?.focus();
    else if (ref.current?.open) inputRef.current?.focus();
  }, [pending]);

  const groups = useMemo(
    () => groupCommands(commands, recentIds, query),
    [commands, recentIds, query]
  );
  const flat = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  const index = flat.length === 0 ? 0 : Math.min(active, flat.length - 1);
  const current = flat[index];

  // A disabled entry is a status, not a destination: keep the highlight on something runnable.
  useEffect(() => {
    setActive((previous) => {
      if (flat.length === 0) return 0;
      if (!flat[previous]?.disabled) return previous;
      const first = flat.findIndex((command) => !command.disabled);
      return first === -1 ? 0 : first;
    });
  }, [flat]);

  const currentId = current?.id;
  useEffect(() => {
    if (!currentId) return;
    document.getElementById(`${idPrefix}-${currentId}`)?.scrollIntoView({ block: "nearest" });
  }, [currentId, idPrefix]);

  const choose = (command: PaletteCommand) => {
    if (command.disabled) return;
    if (command.confirm) {
      setPendingId(command.id);
      return;
    }
    onRun(command);
  };

  const move = (from: number, delta: number) => {
    if (flat.length === 0) return;
    for (let distance = 1; distance <= flat.length; distance++) {
      const next = (from + delta * distance + flat.length * distance) % flat.length;
      if (!flat[next]?.disabled) {
        setActive(next);
        return;
      }
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      move(index, 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      move(index, -1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (current) choose(current);
    } else if (event.key === "Home") {
      event.preventDefault();
      move(-1, 1);
    } else if (event.key === "End") {
      event.preventDefault();
      move(flat.length, -1);
    }
  };

  return (
    <dialog
      ref={ref}
      className="palette"
      aria-label={pending ? undefined : "Commands"}
      aria-labelledby={pending ? confirmTitleId : undefined}
      aria-describedby={pending?.confirm?.body ? confirmBodyId : undefined}
      role={pending ? "alertdialog" : undefined}
      onCancel={(event) => {
        event.preventDefault();
        if (pending) setPendingId(null);
        else onClose();
      }}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="palette-box">
        {pending ? (
          <div className="palette-confirm">
            <h2 className="palette-confirm-title" id={confirmTitleId}>
              {pending.confirm?.title}
            </h2>
            {pending.confirm?.body ? (
              <p className="palette-confirm-body" id={confirmBodyId}>
                {pending.confirm.body}
              </p>
            ) : null}
            <div className="palette-confirm-actions">
              <button ref={cancelRef} type="button" onClick={() => setPendingId(null)}>
                Cancel
              </button>
              <button
                type="button"
                className={pending.confirm?.tone === "danger" ? "danger-solid" : "primary"}
                onClick={() => {
                  const command = pending;
                  setPendingId(null);
                  if (command) onRun(command);
                }}
              >
                {pending.confirm?.label}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="palette-search">
              <svg className="palette-mark" width="15" height="15" viewBox="0 0 15 15" aria-hidden>
                <circle
                  cx="6.5"
                  cy="6.5"
                  r="4.75"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
                <path
                  d="M10.2 10.2 14 14"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
              <input
                ref={inputRef}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                }}
                onKeyDown={onKeyDown}
                placeholder="Search commands…"
                role="combobox"
                aria-label="Search commands"
                aria-expanded
                aria-controls={listId}
                aria-autocomplete="list"
                aria-activedescendant={current ? optionId(current.id) : undefined}
              />
              <kbd className="palette-key">esc</kbd>
            </div>

            <div className="palette-list">
              <div id={listId} role="listbox" aria-label="Commands">
                {groups.map((group) => (
                  <div
                    className="palette-group"
                    key={group.name}
                    role="group"
                    aria-label={group.name}
                  >
                    <div className="palette-group-name" aria-hidden>
                      {group.name}
                    </div>
                    {group.items.map((item) => {
                      const itemIndex = flat.indexOf(item);
                      const selected = itemIndex === index;
                      return (
                        <button
                          key={item.id}
                          id={optionId(item.id)}
                          type="button"
                          role="option"
                          tabIndex={-1}
                          aria-selected={selected}
                          className={selected ? "palette-item on" : "palette-item"}
                          disabled={item.disabled}
                          onMouseMove={() => setActive(itemIndex)}
                          onClick={() => choose(item)}
                        >
                          <span className="palette-label">{item.label}</span>
                          {item.hint ? <span className="palette-hint">{item.hint}</span> : null}
                          {item.disabled && item.disabledReason ? (
                            <span className="palette-why">{item.disabledReason}</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
              {groups.length === 0 ? (
                <p className="palette-empty" role="status">
                  Nothing matches “{query}”.
                </p>
              ) : null}
            </div>

            <div className="palette-foot">
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> move
              </span>
              <span>
                <kbd>↵</kbd> run
              </span>
              <span>
                <kbd>esc</kbd> close
              </span>
              <span className="palette-count" aria-live="polite">
                {flat.length} command{flat.length === 1 ? "" : "s"}
              </span>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
