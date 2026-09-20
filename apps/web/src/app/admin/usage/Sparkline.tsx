import type { ReactElement } from "react";

/**
 * Hand-rolled SVG sparkline. One polyline + axis labels; no charting library for what is a
 * 7-point time series. 30 lines of SVG instead of a 100 KB dependency.
 */
export interface SparklinePoint {
  label: string;
  value: number;
}

const HEIGHT = 80;
const WIDTH = 600;
const PAD_X = 8;
const PAD_Y = 16;

export function Sparkline({ points }: { points: SparklinePoint[] }): ReactElement {
  if (points.length === 0) {
    return <p className="muted">No data yet.</p>;
  }

  const max = Math.max(1, ...points.map((p) => p.value));
  const stepX = (WIDTH - PAD_X * 2) / Math.max(1, points.length - 1);

  const coords = points.map((p, i) => {
    const x = PAD_X + i * stepX;
    const y = HEIGHT - PAD_Y - (p.value / max) * (HEIGHT - PAD_Y * 2);
    return { x, y, ...p };
  });

  const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const area = `${coords[0].x.toFixed(1)},${(HEIGHT - PAD_Y).toFixed(1)} ${polyline} ${coords[coords.length - 1].x.toFixed(1)},${(HEIGHT - PAD_Y).toFixed(1)}`;
  const labels = points.filter((_, i) => i === 0 || i === points.length - 1 || i === Math.floor(points.length / 2));

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className="admin-sparkline"
      role="img"
      aria-label="Token spend, last 7 days"
    >
      <polygon points={area} className="admin-sparkline-area" />
      <polyline points={polyline} className="admin-sparkline-line" />
      {coords.map((c) => (
        <circle key={c.label} cx={c.x} cy={c.y} r={2.5} className="admin-sparkline-dot" />
      ))}
      {labels.map((l) => {
        const idx = points.indexOf(l);
        const x = PAD_X + idx * stepX;
        return (
          <text key={l.label} x={x} y={HEIGHT - 2} className="admin-sparkline-label" textAnchor="middle">
            {l.label}
          </text>
        );
      })}
    </svg>
  );
}