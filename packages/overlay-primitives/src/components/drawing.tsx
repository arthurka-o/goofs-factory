import { useId, type ReactNode } from "react";
import type { ArtTextProps, DrawingPaint, DrawingProps, InkProps, ShapeProps } from "@goofs/goof-sdk/props";
import type { ColorToken } from "@goofs/goof-sdk/tokens";
import { colorVar, defaultTokens } from "../tokens.js";
import { clamp, fontSizeVar, fontWeightVar } from "../utils.js";

export function Drawing({ width, height, viewBox, style, children }: DrawingProps) {
  return (
    <svg width={width} height={height} viewBox={viewBox ?? `0 0 ${width} ${height}`}
      style={{ display: "block", overflow: "visible", ...style }}>
      {children}
    </svg>
  );
}

function color(token: ColorToken) {
  return typeof token === "string" && Object.hasOwn(defaultTokens.color, token) ? colorVar(token) : "none";
}

function paint(value: DrawingPaint, id: string): { value: string; definition?: ReactNode } {
  if (typeof value === "string") return { value: value === "none" ? value : color(value) };
  const colors = value.colors.slice(0, 16);
  if (!colors.length) return { value: "none" };
  const stops = colors.map((token, i) => (
    <stop key={i} offset={i / Math.max(1, colors.length - 1)} stopColor={color(token)} />
  ));
  const definition = value.radial
    ? <radialGradient id={id}>{stops}</radialGradient>
    : <linearGradient id={id} gradientTransform={`rotate(${value.angle ?? 0} .5 .5)`}>{stops}</linearGradient>;
  return { value: `url(#${id})`, definition };
}

function Ink({ ink, open, children }: { ink: InkProps; open?: boolean; children: ReactNode }) {
  const id = useId();
  const { x = 0, y = 0, rotate = 0, opacity, shadow } = ink;
  const fill = paint(ink.fill ?? (open ? "none" : "text"), id + "f");
  const stroke = paint(ink.stroke ?? (open ? "text" : "none"), id + "s");
  const filter = shadow && `drop-shadow(${clamp(shadow.x ?? 0, -512, 512)}px ${
    clamp(shadow.y ?? 0, -512, 512)}px ${clamp(shadow.blur ?? 0, 0, 64)}px ${color(shadow.color)})`;
  return (
    <g transform={`translate(${x} ${y}) rotate(${rotate})`} opacity={opacity} style={{ filter }}
      fill={fill.value} stroke={stroke.value} strokeWidth={ink.strokeWidth}
      strokeLinejoin="round" strokeLinecap="round" paintOrder="stroke fill">
      {(fill.definition || stroke.definition) && <defs>{fill.definition}{stroke.definition}</defs>}
      {children}
    </g>
  );
}

function polar(radius: number, degrees: number) {
  const radians = degrees * Math.PI / 180;
  return `${radius * Math.sin(radians)},${-radius * Math.cos(radians)}`;
}

function geometry(p: ShapeProps) {
  switch (p.kind) {
    case "rect": return <rect width={p.width} height={p.height} rx={p.radius} />;
    case "circle": return <circle r={p.r} />;
    case "ellipse": return <ellipse rx={p.rx} ry={p.ry} />;
    case "polygon": return <polygon points={p.points} />;
    case "polyline": return <polyline points={p.points} />;
    case "path": return <path d={p.d} />;
    case "star": {
      const n = Math.round(clamp(p.points ?? 5, 3, 128));
      const inner = p.innerR ?? p.r * 0.45;
      const points = Array.from({ length: n * 2 }, (_, i) => polar(i % 2 ? inner : p.r, i * 180 / n));
      return <polygon points={points.join(" ")} />;
    }
    case "arc": {
      const { r, start = 0, sweep } = p;
      if (!sweep) return null;
      if (Math.abs(sweep) >= 360) return <circle r={r} />;
      const flags = `${Math.abs(sweep) > 180 ? 1 : 0} ${sweep > 0 ? 1 : 0}`;
      return <path d={`M${polar(r, start)} A${r} ${r} 0 ${flags} ${polar(r, start + sweep)}`} />;
    }
  }
}

export function Shape(props: ShapeProps) {
  return <Ink ink={props} open={props.kind === "arc" || props.kind === "polyline"}>{geometry(props)}</Ink>;
}

export function ArtText(props: ArtTextProps) {
  const id = useId();
  const { path, anchor = "start", size = "xl", weight = "bold", mono, italic, spacing, children } = props;
  const offset = { start: "0%", middle: "50%", end: "100%" }[anchor];
  return (
    <Ink ink={props}>
      {path && <defs><path id={id} d={path} /></defs>}
      <text textAnchor={anchor} letterSpacing={spacing} fontStyle={italic ? "italic" : "normal"}
        fontFamily={mono ? "var(--gf-font-mono)" : "var(--gf-font-family)"}
        fontSize={typeof size === "number" ? size : fontSizeVar(size)}
        fontWeight={typeof weight === "number" ? weight : fontWeightVar(weight)}>
        {path ? <textPath href={`#${id}`} startOffset={offset}>{children}</textPath> : children}
      </text>
    </Ink>
  );
}
