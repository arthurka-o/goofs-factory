import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { InfoWidgetProps, InfoWidgetRow } from "@goofs/goof-sdk/props";
import { defaultTokens } from "../tokens.js";
import { clamp } from "../utils.js";
import { Anchor } from "./layout.js";

// Keep the stylesheet with the component so unrelated overlays pay no bundle cost.
const css = `
.gf-widget-frame {
  --ink: ${defaultTokens.color.bg};
  --paper: ${defaultTokens.color.text};
  --blue: var(--gf-color-accent);
  --enter: gf-widget-enter calc(var(--gf-motion-standard-ms) * 1ms) var(--gf-motion-easing) both;
  position: fixed;
  inset: 2.6em;
  overflow: hidden;
  pointer-events: none;
  font: var(--gf-font-weight-medium) min(100vw / 96, 100vh / 54) / 1.16 var(--gf-font-family);
  font-variant-numeric: tabular-nums;
  letter-spacing: -.02em;
  overflow-wrap: anywhere;
}
.gf-stage:not([data-fit="fill"]) .gf-widget-frame {
  font-size: min(var(--gf-stage-width) / 96, var(--gf-stage-height) / 54);
}
.gf-widget {
  width: 38em;
  min-width: 0;
  border-radius: .6em;
  overflow: hidden;
  background: var(--paper);
  color: var(--ink);
  animation: var(--enter);
}
.gf-widget[data-bars] { width: 45em }
.gf-widget header { background: var(--ink); color: var(--paper); padding-bottom: 1.75em }
.gf-widget-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: .6em 1em;
  padding-right: 2em;
}
.gf-widget-flag {
  display: flex;
  align-items: center;
  gap: 1em;
  min-height: 4em;
  padding: .5em 2.85em .5em 2em;
  background: var(--blue);
  clip-path: polygon(0 0, 100% 0, calc(100% - 1.35em) 100%, 0 100%);
}
.gf-widget-flag svg { width: 2em; height: 2em; flex: none }
.gf-widget-flag b { font-size: 1.85em; font-weight: 710 }
.gf-widget-meta { margin-left: auto; font-size: 1.8em; letter-spacing: -.015em }
.gf-widget-headline { margin: 1.35em 2em 0 }
.gf-widget-headline b { display: block; font-weight: 720; text-wrap: balance; line-height: 1.13; letter-spacing: -.036em }
.gf-widget-rows { padding: .35em 2em .45em }
.gf-widget-row { animation: var(--enter) }
.gf-widget-line { display: flex; align-items: center; gap: 1.6em; min-height: 5.25em }
.gf-widget-line small { flex: none; min-width: 1.45em; font-size: 1.75em; color: color-mix(in srgb, var(--ink) 70%, var(--paper)) }
.gf-widget-line span { font-size: 2.12em; font-weight: 590; letter-spacing: -.028em }
.gf-widget-line strong { margin-left: auto; font-size: 2.1em; letter-spacing: -.035em; font-weight: 740 }
.gf-widget-line svg { width: 2.4em; height: 2.4em; flex: none; color: var(--blue); animation: var(--enter) }
.gf-widget-line svg + span { font-weight: 750 }
.gf-widget-row + .gf-widget-row .gf-widget-line { border-top: .12em solid color-mix(in srgb, var(--ink) 16%, var(--paper)) }
.gf-widget-row[data-bar] { padding: 1.05em 0 }
.gf-widget-row[data-bar] .gf-widget-line { gap: 1em; min-height: 0; margin-bottom: .72em; border: 0 }
.gf-widget-track { height: .74em; background: color-mix(in srgb, var(--ink) 12%, var(--paper)) }
.gf-widget-fill {
  height: 100%;
  background: var(--blue);
  transform-origin: left;
  transition: transform calc(var(--gf-motion-slow-ms) * 1ms) var(--gf-motion-easing);
}
.gf-widget-rows:has([data-highlight]) [data-bar]:not([data-highlight]) .gf-widget-fill {
  background: var(--gf-color-text-faint);
}
@keyframes gf-widget-enter { from { opacity: 0; transform: translateY(.32em) } }
@media (prefers-reduced-motion: reduce) {
  .gf-widget-frame { --enter: none }
  .gf-widget-fill { transition: none }
}
`;

function WidgetRow({ row }: { row: InfoWidgetRow }): ReactNode {
  const percent = row.percent === undefined ? undefined : clamp(row.percent, 0, 100);
  return (
    <div className="gf-widget-row" data-bar={percent !== undefined || undefined} data-highlight={row.highlight || undefined}>
      <div className="gf-widget-line">
        {row.rank !== undefined && <small>{String(row.rank).padStart(2, "0")}</small>}
        {row.highlight && (
          <svg viewBox="0 0 24 24" fill="none" aria-label="✓">
            <path d="m3 12 6 6L21 5" stroke="currentColor" strokeWidth="3.6" />
          </svg>
        )}
        <span>{row.label}</span>
        {row.value !== undefined && <strong>{row.value}</strong>}
      </div>
      {percent !== undefined && (
        <div className="gf-widget-track" role="meter" aria-label={row.label}
          aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <div className="gf-widget-fill" style={{ transform: `scaleX(${percent / 100})` }} />
        </div>
      )}
    </div>
  );
}

export function InfoWidget({ label, headline, meta, rows = [], position = "top-left" }: InfoWidgetProps): ReactNode {
  const frame = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  const bars = rows.some(row => row.percent !== undefined);
  const length = String(headline).length;
  const fontSize = bars ? "2.8em" : length > 18 ? "2.2em" : length > 13 ? "2.6em" : "3.6em";

  // Fit wrapped text inside the safe area without feeding the scaled size back into layout.
  useLayoutEffect(() => {
    const area = frame.current;
    const sheet = card.current;
    if (!area || !sheet) return;
    const fit = () => {
      sheet.style.scale = String(Math.min(1, area.clientHeight / Math.max(1, sheet.offsetHeight)));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(area);
    observer.observe(sheet);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={frame} className="gf-widget-frame">
      <style href="gf-info-widget" precedence="default">{css}</style>
      <Anchor to={position} inset={0}>
        <section ref={card} className="gf-widget" data-bars={bars || undefined}
          style={{ transformOrigin: position.replace("-", " ") }}>
          <header>
            <div className="gf-widget-strip">
              <div className="gf-widget-flag">
                <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor">
                  <path d={bars ? "M1 10h4v9H1zM8 1h4v18H8zM15 6h4v13h-4z" : "M1 4h11V.5L20 6l-8 5.5V8H1zM1 12h7v3H1zM1 17h12v2.5H1z"} />
                </svg>
                <b>{label}</b>
              </div>
              {meta != null && <span className="gf-widget-meta">{meta}</span>}
            </div>
            <div className="gf-widget-headline"><b style={{ fontSize }}>{headline}</b></div>
          </header>
          {rows.length > 0 && (
            <div className="gf-widget-rows">
              {rows.map(row => <WidgetRow key={row.key} row={row} />)}
            </div>
          )}
        </section>
      </Anchor>
    </div>
  );
}
