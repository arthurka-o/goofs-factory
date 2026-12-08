import type { ReactNode } from "react";
import "./globals.css";
import { ThemeSync } from "./ThemeSync";

export const metadata = {
  title: "Goofs Factory",
  description: "Interactive stream segments, generated from primitives",
  icons: {
    icon: [
      { url: "/goof-mark.svg", type: "image/svg+xml" },
      { url: "/favicon-32.png", sizes: "32x32" },
    ],
    apple: "/apple-icon.png",
  },
};

/** Applies the stored theme before the first paint. Same rules as `src/lib/theme.ts`. */
const THEME_SCRIPT = `
(function () {
  try {
    var p = localStorage.getItem("goofs.theme");
    if (p !== "light" && p !== "system") p = "dark";
    var light = p === "light" || (p === "system" && matchMedia("(prefers-color-scheme: light)").matches);
    document.documentElement.dataset.theme = light ? "light" : "dark";
  } catch (e) {}
})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The script below sets `data-theme` before React hydrates, so the attribute is in the DOM
    // but not in the tree React renders. `suppressHydrationWarning` is what keeps that quiet.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        {children}
        <ThemeSync />
      </body>
    </html>
  );
}
