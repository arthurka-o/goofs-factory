"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { GUIDE, STATUS_LABEL, type GuideEntry } from "./entries";

/**
 * The guide layer: a toggleable annotation pass over the real panel.
 *
 * It is a *layer*, not a mode — the panel stays fully operable with it on, and pins are
 * separate click targets from the controls they annotate. That matters because the thing worth
 * explaining is usually what happens when you press the button, so making you choose between
 * reading and pressing would defeat it.
 *
 * Kept visually distinct from the product on purpose (see `.g-pin` / `.g-dock` in globals.css):
 * an annotation that looks like a feature is worse than no annotation.
 */

interface GuideApi {
  on: boolean;
  activeId: string | null;
  toggle(): void;
  open(id: string): void;
  close(): void;
}

const GuideContext = createContext<GuideApi | null>(null);

export function useGuide(): GuideApi {
  const ctx = useContext(GuideContext);
  if (!ctx) throw new Error("useGuide must be used inside <GuideProvider>");
  return ctx;
}

export function GuideProvider({ children }: { children: ReactNode }) {
  const [on, setOn] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);

  const api = useMemo<GuideApi>(
    () => ({
      on,
      activeId,
      toggle: () =>
        setOn((prev) => {
          if (prev) setActiveId(null);
          return !prev;
        }),
      open: (id) => setActiveId((prev) => (prev === id ? null : id)),
      close: () => setActiveId(null),
    }),
    [on, activeId]
  );

  return (
    <GuideContext.Provider value={api}>
      <div className={on ? "studio guiding" : "studio"}>{children}</div>
    </GuideContext.Provider>
  );
}

export function GuideToggle() {
  const { on, toggle } = useGuide();
  return (
    <button className="g-toggle" aria-pressed={on} onClick={toggle}>
      <span className="g-toggle-dot" />
      {on ? "Hide guide" : "Explain this panel"}
    </button>
  );
}

/**
 * Wraps a piece of UI and hangs a pin off it.
 *
 * Renders its wrapper element unconditionally rather than only when the guide is on, so
 * turning the layer on cannot reflow the panel underneath it.
 */
export function G({
  id,
  as: Tag = "div",
  className,
  children,
}: {
  id: string;
  as?: "div" | "span" | "section" | "header";
  className?: string;
  children: ReactNode;
}) {
  const { on, activeId, open } = useGuide();
  const entry = GUIDE[id];

  const classes = ["g-anchor", className].filter(Boolean).join(" ");

  return (
    <Tag className={classes}>
      {children}
      {on && entry ? (
        <button
          type="button"
          className={activeId === id ? "g-pin g-pin-active" : "g-pin"}
          aria-label={`Explain: ${entry.title}`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            open(id);
          }}
        >
          ?
        </button>
      ) : null}
    </Tag>
  );
}

export function GuideDock() {
  const { activeId, close } = useGuide();
  const entry: GuideEntry | undefined = activeId ? GUIDE[activeId] : undefined;

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") close();
    },
    [close]
  );

  return (
    <aside
      className={entry ? "g-dock g-dock-open" : "g-dock"}
      aria-label="Guide"
      aria-hidden={!entry}
      onKeyDown={onKeyDown}
    >
      {entry ? (
        <>
          <header className="g-dock-head">
            <span className="g-dock-eyebrow">Guide</span>
            <button className="g-dock-close" onClick={close} aria-label="Close guide">
              ×
            </button>
          </header>

          <div className="g-dock-body">
            <span className={`g-status g-status-${entry.status}`}>
              {STATUS_LABEL[entry.status]}
            </span>
            <h2>{entry.title}</h2>

            <section className="g-sec">
              <h3>What it does</h3>
              <p>{entry.what}</p>
            </section>

            <section className="g-sec">
              <h3>What is really happening</h3>
              <p>{entry.how}</p>
            </section>

            {entry.where ? (
              <section className="g-sec">
                <h3>In the codebase</h3>
                <code className="g-where">{entry.where}</code>
              </section>
            ) : null}

            {entry.code ? (
              <section className="g-sec">
                <h3>The code</h3>
                <pre className="g-code">{entry.code}</pre>
              </section>
            ) : null}
          </div>
        </>
      ) : null}
    </aside>
  );
}
