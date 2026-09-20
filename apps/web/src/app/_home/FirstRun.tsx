"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * The first-run product intro. A short, skippable, gacha-style presentation shown to a
 * streamer the first time they land on the dashboard.
 *
 * Different scope from the panel's `guide/` layer: that one annotates the control panel,
 * this one introduces the product. Same visual idea (an overlay that hands control back
 * afterwards), different audience.
 *
 * Storage is localStorage on purpose — closed beta is single-device for now, and a fresh
 * browser is a cheap re-show. Move to a per-streamer flag when multi-device becomes real.
 */

const STORAGE_KEY = "goofs.firstRunSeen";

type Slide = {
  /** Image source for the slide. `null` renders a placeholder slot until art lands. */
  image: { src: string; alt: string } | null;
  headline: string;
  body: string;
};

const SLIDES: Slide[] = [
  {
    image: null,
    headline: "What is this.",
    body: "Goofs are tiny interactive widgets your viewers trigger from chat. You drop them into OBS like a browser source.",
  },
  {
    image: null,
    headline: "Pick or build.",
    body: "The library has ready-made ones. Or describe what you want and we'll build it for you.",
  },
  {
    image: null,
    headline: "You're in control.",
    body: "A panel on your laptop runs them. Test mode rehearses against a fake chat before going live.",
  },
  {
    image: null,
    headline: "Try one.",
    body: "Open a library goof, copy its browser source URL into OBS, and you're on stream.",
  },
];

export function FirstRun() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const nextRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(STORAGE_KEY) !== "1") setOpen(true);
    } catch {
      /* localStorage blocked — fail silent, do not show */
    }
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
    };
    window.addEventListener("keydown", onKey);
    nextRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, dismiss, goNext, goPrev]);

  if (!open) return null;

  const slide = SLIDES[index];
  const isLast = index === SLIDES.length - 1;

  return (
    <div
      className="firstrun-scrim"
      role="dialog"
      aria-modal="true"
      aria-labelledby="firstrun-headline"
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss();
      }}
    >
      <div className="firstrun-card">
        <div className="firstrun-image" aria-hidden>
          {slide.image ? (
            <img className="firstrun-image-img" src={slide.image.src} alt={slide.image.alt} />
          ) : (
            <span className="firstrun-image-placeholder">picture TBD</span>
          )}
        </div>

        <h2 id="firstrun-headline" className="firstrun-headline">
          {slide.headline}
        </h2>
        <p className="firstrun-body">{slide.body}</p>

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
            <button
              ref={nextRef}
              type="button"
              className="primary"
              onClick={goNext}
            >
              {isLast ? "Show me the library" : "Next"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
