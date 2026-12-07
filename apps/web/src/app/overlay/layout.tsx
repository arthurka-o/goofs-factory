import type { ReactNode } from "react";

/** The root layout paints a solid background, so `background: transparent` and `overflow: hidden` must be forced here, not inherited. */
export default function OverlayLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <style>{`
        html, body {
          background: transparent !important;
          margin: 0;
          overflow: hidden;
        }
      `}</style>
      {children}
    </>
  );
}
