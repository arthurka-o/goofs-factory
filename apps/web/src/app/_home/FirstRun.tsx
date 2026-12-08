"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/** First-run state lives in localStorage, so a new browser or cleared site data re-shows the intro. */

const STORAGE_KEY = "goofs.firstRunSeen";

/** The account menu asks for the intro to be shown again. */
export const FIRST_RUN_REPLAY = "goofs:firstrun-replay";

type Slide = {
  headline: string;
  body: string;
};

const SLIDES: Slide[] = [
  {
    headline: "What is this.",
    body: "Goofs are tiny interactive widgets your viewers trigger from chat. You drop them into OBS like a browser source.",
  },
  {
    headline: "Pick or build.",
    body: "The library has ready-made ones. Or describe what you want and we'll build it for you.",
  },
  {
    headline: "You're in control.",
    body: "A panel on your laptop runs them. Test mode rehearses against a fake chat before going live.",
  },
  {
    headline: "Try one.",
    body: "Open a library goof, copy its browser source URL into OBS, and you're on stream.",
  },
];

export function FirstRun() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const nextRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(STORAGE_KEY) !== "1") setOpen(true);
    } catch {
      /* localStorage blocked — fail silent, do not show */
    }
  }, []);

  useEffect(() => {
    const onReplay = () => {
      setIndex(0);
      setOpen(true);
    };
    window.addEventListener(FIRST_RUN_REPLAY, onReplay);
    return () => window.removeEventListener(FIRST_RUN_REPLAY, onReplay);
  }, []);

  const markSeen = useCallback(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      /* ignore */
    }
  }, []);

  const dismiss = useCallback(() => {
    markSeen();
    setOpen(false);
  }, [markSeen]);

  const finish = useCallback(() => {
    markSeen();
    setOpen(false);
    router.push("/?s=library");
  }, [markSeen, router]);

  const goNext = useCallback(() => {
    if (index < SLIDES.length - 1) {
      setIndex(index + 1);
    } else {
      finish();
    }
  }, [index, finish]);

  const goPrev = useCallback(() => {
    if (index > 0) setIndex(index - 1);
  }, [index]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
      else if (e.key === "ArrowRight") goNext();
      else if (e.key === "ArrowLeft") goPrev();
      else if (e.key === "Tab") {
        // The intro is the only thing on screen, so Tab stays inside the card.
        const focusable = cardRef.current?.querySelectorAll<HTMLElement>("button, [href]");
        if (!focusable || focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    nextRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, dismiss, goNext, goPrev]);

  if (!open) return null;

  const slide = SLIDES[index];
  const isLast = index === SLIDES.length - 1;

  return (
    <div className="firstrun-scrim" role="dialog" aria-modal="true" aria-labelledby="firstrun-headline">
      <div className="firstrun-card" ref={cardRef}>
        <p className="firstrun-step">
          Step {index + 1} of {SLIDES.length}
        </p>

        <h2 id="firstrun-headline" className="firstrun-headline">
          {slide.headline}
        </h2>
        <p className="firstrun-body" aria-live="polite">
          {slide.body}
        </p>

        <div className="firstrun-foot">
          <div className="firstrun-dots" aria-hidden>
            {SLIDES.map((_, i) => (
              <span key={i} className={`firstrun-dot${i === index ? " on" : ""}`} />
            ))}
          </div>

          <div className="firstrun-actions">
            <button type="button" className="btn-quiet" onClick={dismiss}>
              Skip
            </button>
            {index > 0 ? (
              <button type="button" className="btn-quiet" onClick={goPrev}>
                Back
              </button>
            ) : null}
            <button ref={nextRef} type="button" className="primary" onClick={goNext}>
              {isLast ? "Show me the library" : "Next"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
