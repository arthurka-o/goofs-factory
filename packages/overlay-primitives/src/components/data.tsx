import { useMemo, type ReactNode } from "react";
import type {
  BarChartProps,
  KeyValueProps,
  ProgressBarProps,
  ScoreboardProps,
  SparklineProps,
  StatProps,
  TimerProps,
} from "@goofs/goof-sdk/props";
import { colorVar } from "../tokens.js";
import { clamp, fontSizeVar, formatClock, formatSeconds, styleVars, toneVar } from "../utils.js";

/** Number with a label. */
export function Stat({ label, value, delta, suffix, tone = "neutral", size = "xl", children }: StatProps): ReactNode {
  return (
    <div className="gf-stat" style={styleVars({ "--gf-stat-tone": toneVar(tone), "--gf-stat-size": fontSizeVar(size) })}>
      <span className="gf-stat-value">
        {value}
        {suffix ? <span className="gf-stat-suffix">{suffix}</span> : null}
      </span>
      {delta === undefined ? null : (
        <span className="gf-stat-delta" data-direction={delta >= 0 ? "up" : "down"}>
          {delta >= 0 ? "+" : ""}
          {delta}
        </span>
      )}
      <span className="gf-stat-label">{label}</span>
      {children}
    </div>
  );
}

/** Bounded progress track. */
export function ProgressBar({
  value,
  max = 100,
  min = 0,
  tone = "accent",
  showValue = false,
  label,
  animated = true,
  size = 8,
}: ProgressBarProps): ReactNode {
  const safeMax = max > min ? max : min + 1;
  const bounded = clamp(Number.isFinite(value) ? value : min, min, safeMax);
  const percent = ((bounded - min) / (safeMax - min)) * 100;
  return (
    <div className="gf-progress-wrap">
      {label === undefined ? null : <span className="gf-progress-label">{label}</span>}
      <div
        className="gf-progress"
        data-animated={animated ? "1" : "0"}
        style={styleVars({
          "--gf-progress-tone": toneVar(tone),
          "--gf-progress-size": size + "px",
          "--gf-progress-value": percent + "%",
        })}
        role="progressbar"
        aria-valuenow={bounded}
        aria-valuemin={min}
        aria-valuemax={safeMax}
      >
        <div className="gf-progress-fill" />
      </div>
      {showValue ? <span className="gf-progress-value">{Math.round(bounded)}</span> : null}
    </div>
  );
}

/** DOM bar chart. */
export function BarChart({ data, max, height = 120, showAxis = false, children }: BarChartProps): ReactNode {
  const ceiling = max ?? data.reduce((top, item) => Math.max(top, item.value), 0);
  const scale = ceiling > 0 ? ceiling : 1;
  return (
    <div className="gf-barchart" style={styleVars({ "--gf-barchart-height": height + "px" })}>
      <div className="gf-barchart-bars">
        {data.map((item) => (
          <div className="gf-barchart-item" key={item.key}>
            <div
              className="gf-barchart-bar"
              style={styleVars({
                "--gf-barchart-bar-height": clamp((item.value / scale) * 100, 0, 100) + "%",
                "--gf-barchart-bar-color": item.color ? colorVar(item.color) : "var(--gf-color-accent)",
              })}
            />
          </div>
        ))}
      </div>
      {showAxis ? (
        <div className="gf-barchart-axis">
          {data.map((item) => (
            <span className="gf-barchart-tick" key={item.key}>
              {item.label}
            </span>
          ))}
        </div>
      ) : null}
      {children}
    </div>
  );
}

/** Compact trend line. At most 256 points are read. */
export function Sparkline({ values, width = 120, height = 28, stroke = "accent", fill = false, min, max, children }: SparklineProps): ReactNode {
  const points = values.slice(0, 256);
  const bounds = useMemo(() => {
    const lowest = min ?? (points.length ? Math.min(...points) : 0);
    const highest = max ?? (points.length ? Math.max(...points) : 1);
    return { lowest, highest: highest > lowest ? highest : lowest + 1 };
  }, [points, min, max]);

  const path = useMemo(() => {
    if (points.length === 0) return "";
    const step = points.length > 1 ? width / (points.length - 1) : 0;
    return points
      .map((value, index) => {
        const x = index * step;
        const y = height - ((value - bounds.lowest) / (bounds.highest - bounds.lowest)) * height;
        return (index === 0 ? "M" : "L") + x.toFixed(2) + " " + y.toFixed(2);
      })
      .join(" ");
  }, [points, width, height, bounds]);

  const area = path ? path + " L" + width + " " + height + " L0 " + height + " Z" : "";

  return (
    <svg className="gf-sparkline" width={width} height={height} viewBox={"0 0 " + width + " " + height} role="img">
      {fill ? <path d={area} fill={colorVar(stroke)} fillOpacity={0.16} stroke="none" /> : null}
      <path d={path} fill="none" stroke={colorVar(stroke)} strokeWidth={1.5} strokeLinecap="round" />
      {children}
    </svg>
  );
}

/** Pure display of a logic-time value. */
export function Timer({
  remainingMs,
  totalMs,
  label,
  urgentBelowMs = 10000,
  format = "clock",
  paused = false,
}: TimerProps): ReactNode {
  const remaining = Math.max(0, Math.round(remainingMs));
  const urgent = !paused && remaining <= urgentBelowMs;
  const text = format === "seconds" ? formatSeconds(remaining) : formatClock(remaining);
  return (
    <div className="gf-timer" data-urgent={urgent ? "1" : "0"} data-paused={paused ? "1" : "0"}>
      {label === undefined ? null : <span className="gf-timer-label">{label}</span>}
      <span className="gf-timer-value">{text}</span>
      {totalMs === undefined ? null : (
        <span className="gf-timer-total">/ {format === "seconds" ? formatSeconds(totalMs) : formatClock(totalMs)}</span>
      )}
    </div>
  );
}

/** Label and value pair. */
export function KeyValue({ label, value, align = "left", children }: KeyValueProps): ReactNode {
  return (
    <div className="gf-keyvalue" data-align={align}>
      <span className="gf-keyvalue-label">{label}</span>
      <span className="gf-keyvalue-value">{value}</span>
      {children}
    </div>
  );
}

/** Ranked list. */
export function Scoreboard({ rows, maxRows = 10, highlightFirst = true, children }: ScoreboardProps): ReactNode {
  const visible = rows.slice(0, Math.max(0, maxRows));
  return (
    <ol className="gf-scoreboard">
      {visible.map((row, index) => (
        <li className="gf-scoreboard-row" key={row.key} data-highlight={highlightFirst && index === 0 ? "1" : "0"}>
          <span className="gf-scoreboard-place">{row.place ?? index + 1}</span>
          <span className="gf-scoreboard-name">{row.name}</span>
          <span className="gf-scoreboard-score">{row.score}</span>
        </li>
      ))}
      {children}
    </ol>
  );
}
