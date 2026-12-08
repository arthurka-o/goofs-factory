"use client";

import { useEffect, useRef, useState } from "react";

/** The persistent overflow: everything that is not part of the current step lives behind it. */
export function MoreMenu({
  onAsk,
  onDeveloper,
  onReset,
}: {
  onAsk: () => void;
  onDeveloper: () => void;
  onReset: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // Focus moves into the menu so it is usable from the keyboard, and comes back on Escape.
    menu.current?.querySelector("button")?.focus();
    const onDoc = (event: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const pick = (action: () => void) => () => {
    setOpen(false);
    trigger.current?.focus();
    action();
  };

  return (
    <div className="more" ref={wrap}>
      <button
        ref={trigger}
        type="button"
        className="more-trigger"
        aria-expanded={open}
        aria-controls="control-more"
        onClick={() => setOpen((value) => !value)}
      >
        <span aria-hidden>⋯</span> More
      </button>

      {open ? (
        <div
          className="more-menu"
          id="control-more"
          ref={menu}
          onKeyDown={(event) => {
            // Digits are control hotkeys on the page; inside the menu they are just typing.
            if (/^[1-9]$/.test(event.key)) event.stopPropagation();
          }}
        >
          <button type="button" className="more-item" onClick={pick(onAsk)}>
            Ask for a change
          </button>
          <button type="button" className="more-item" onClick={pick(onDeveloper)}>
            Developer tools
          </button>
          <div className="more-sep" />
          <button type="button" className="more-item more-item-danger" onClick={pick(onReset)}>
            Reset goof state
          </button>
        </div>
      ) : null}
    </div>
  );
}
