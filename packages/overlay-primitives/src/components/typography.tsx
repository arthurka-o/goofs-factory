import type { ReactNode } from "react";
import type { IconProps, TextProps } from "@goofs/goof-sdk/props";
import { colorVar } from "../tokens.js";
import { fontSizeVar, fontWeightVar, styleVars } from "../utils.js";

/** Text run. */
export function Text({
  as = "span",
  size = "lg",
  weight = "regular",
  color = "text",
  align = "left",
  maxLines,
  uppercase = false,
  shadow = false,
  tabular = false,
  children,
}: TextProps): ReactNode {
  const Tag = as;
  return (
    <Tag
      className="gf-text"
      data-uppercase={uppercase ? "1" : "0"}
      data-tabular={tabular ? "1" : "0"}
      style={styleVars({
        "--gf-text-size": fontSizeVar(size),
        "--gf-text-weight": fontWeightVar(weight),
        "--gf-text-color": colorVar(color),
        "--gf-text-align": align,
        "--gf-text-shadow": shadow ? "var(--gf-shadow-sm)" : "none",
        "--gf-text-lines": maxLines === undefined ? undefined : String(maxLines),
      })}
    >
      {children}
    </Tag>
  );
}

/** 16x16 line glyphs. Unknown names fall back to a neutral dot. */
const ICON_PATHS: Readonly<Record<string, string>> = {
  dot: "M8 9.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3z",
  check: "M3 8.5l3.2 3.2L13 5",
  x: "M4 4l8 8M12 4l-8 8",
  chevronRight: "M6 3.5L10.5 8 6 12.5",
  chevronDown: "M3.5 6L8 10.5 12.5 6",
  chevronLeft: "M10 3.5L5.5 8 10 12.5",
  arrowUp: "M8 12.5V3.5M4 7.5L8 3.5l4 4",
  arrowDown: "M8 3.5v9M4 8.5l4 4 4-4",
  plus: "M8 3.5v9M3.5 8h9",
  minus: "M3.5 8h9",
  star: "M8 2.5l1.8 3.7 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L2.2 6.8l4-.6z",
  heart: "M8 13S2.5 9.6 2.5 6.2A2.7 2.7 0 018 5a2.7 2.7 0 015.5 1.2C13.5 9.6 8 13 8 13z",
  bolt: "M9 2L4 8.5h3L7 14l5-6.5H9z",
  trophy: "M5 3h6v3a3 3 0 01-6 0zM5 4H3v1.5A2.5 2.5 0 005.5 8M11 4h2v1.5A2.5 2.5 0 0110.5 8M8 9v3M6 13h4",
  skull: "M8 2.5c3 0 5 2.1 5 4.8 0 1.6-.7 2.5-1.5 3.1v1.6h-7V10.4C4 9.8 3 8.9 3 7.3 3 4.6 5 2.5 8 2.5zM6 7.5h.01M10 7.5h.01",
  chat: "M3 4.5h10v6H7l-3 2v-2H3z",
  user: "M8 8a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM3.5 13a4.5 4.5 0 019 0",
  mic: "M8 2.5a1.8 1.8 0 011.8 1.8v3.4a1.8 1.8 0 11-3.6 0V4.3A1.8 1.8 0 018 2.5zM4.5 7.8a3.5 3.5 0 007 0M8 11.3v2.2",
  music: "M6 12V4l6-1.5V11M6 12a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zM12 11a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0z",
  clock: "M8 3a5 5 0 100 10A5 5 0 008 3zM8 5.5V8l2 1.5",
  play: "M5.5 3.5l7 4.5-7 4.5z",
  pause: "M6 3.5v9M10 3.5v9",
  stop: "M4.5 4.5h7v7h-7z",
  volume: "M4 6h2.5L9 3.5v9L6.5 10H4zM11 6.2a2.6 2.6 0 010 3.6",
  camera: "M3 5.5h3l1-1.5h2l1 1.5h3v7H3zM8 9a1.8 1.8 0 100-3.6A1.8 1.8 0 008 9z",
  warn: "M8 2.5l6 10.5H2zM8 6.5v3.5M8 11.8h.01",
  info: "M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM8 7v3.5M8 5h.01",
  settings: "M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4",
  target: "M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z",
  flame: "M8 2.5s3 2.2 3 5a3 3 0 11-6 0c0-1.2.6-2 1-2.6 0 1 .6 1.6 1.2 1.6.8 0 1.2-.7 1.2-1.8 0-.7-.4-1.4-.4-2.2z",
};

export function Icon({ name, size = 16, color = "text", strokeWidth = 1 }: IconProps): ReactNode {
  const path = ICON_PATHS[name] ?? ICON_PATHS["dot"];
  return (
    <svg
      className="gf-icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      focusable="false"
      style={{ stroke: colorVar(color) }}
    >
      <path d={path} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export const iconNames: readonly string[] = Object.keys(ICON_PATHS);
