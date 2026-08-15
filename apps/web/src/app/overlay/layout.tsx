import type { ReactNode } from "react";

/**
 * Overlay routes opt out of the app's own chrome entirely.
 *
 * `background: transparent` and `overflow: hidden` are forced here rather than left to
 * inherit: the root layout paints a solid panel background, which in OBS would composite as
 * an opaque rectangle over the streamer's gameplay — and a stray scrollbar on stream is the
 * other classic Browser Source surprise.
 */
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
