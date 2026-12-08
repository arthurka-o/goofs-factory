"use client";

import { useEffect, useState } from "react";
import { applyPref, readPref, THEME_PREFS, writePref, type ThemePref } from "@/lib/theme";

const LABELS: Record<ThemePref, string> = {
  dark: "Dark",
  light: "Light",
  system: "System",
};

/** Picks the panel's theme. The choice is per browser, not per account. */
export function ThemePicker() {
  const [pref, setPref] = useState<ThemePref>("dark");

  useEffect(() => {
    setPref(readPref());
  }, []);

  const choose = (next: ThemePref) => {
    writePref(next);
    applyPref(next);
    setPref(next);
  };

  return (
    <div className="seg" role="group" aria-label="Theme">
      {THEME_PREFS.map((option) => (
        <button
          key={option}
          type="button"
          className={pref === option ? "seg-on" : ""}
          aria-pressed={pref === option}
          onClick={() => choose(option)}
        >
          {LABELS[option]}
        </button>
      ))}
    </div>
  );
}
