"use client";

import { useEffect } from "react";
import { applyPref, readPref } from "@/lib/theme";

/**
 * Keeps `<html>` in step with the stored preference, including an OS change while the preference
 * is `system`. The page paints the theme before this mounts; this is the part that follows along.
 */
export function ThemeSync() {
  useEffect(() => {
    applyPref(readPref());
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => {
      if (readPref() === "system") applyPref("system");
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  return null;
}
