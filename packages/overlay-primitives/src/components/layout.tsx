import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  AnchorProps,
  BoxProps,
  DividerProps,
  GridProps,
  LayerProps,
  RowProps,
  SpacerProps,
  StackProps,
  StageProps,
} from "@goofs/goof-sdk/props";
import { colorVar } from "../tokens.js";
import { radiusVar, shadowVar, spaceVar, styleVars } from "../utils.js";
import { StageScale } from "./stage-scale.js";

function scaleFor(
  frameWidth: number,
  frameHeight: number,
  width: number,
  height: number,
  fit: StageProps["fit"],
): number {
  if (frameWidth <= 0 || frameHeight <= 0) return 0;
  if (fit === "none" || fit === "fill") return 1;
  const horizontal = frameWidth / width;
  const vertical = frameHeight / height;
  return fit === "cover" ? Math.max(horizontal, vertical) : Math.min(horizontal, vertical);
}

/** Root scaling box of a view. The design size is fixed; the frame scales it. */
export function Stage({
  width = 1920,
  height = 1080,
  fit = "contain",
  background = "transparent",
  safeArea = true,
  children,
}: StageProps): ReactNode {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(0);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const update = (): void => {
      const rect = frame.getBoundingClientRect();
      setScale(scaleFor(rect.width, rect.height, width, height, fit));
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [width, height, fit]);

  return (
    <div className="gf-stage-frame" ref={frameRef}>
      <div
        className="gf-stage"
        data-fit={fit}
        data-safe={safeArea ? "1" : "0"}
        style={styleVars({
          "--gf-stage-width": width + "px",
          "--gf-stage-height": height + "px",
          "--gf-stage-scale": String(scale || 1),
          "--gf-stage-bg": background === "transparent" ? "transparent" : colorVar(background),
        })}
      >
        <div className="gf-stage-safe">
          <StageScale.Provider value={scale}>{children}</StageScale.Provider>
        </div>
      </div>
    </div>
  );
}

/** Absolute full-bleed stacking layer. */
export function Layer({ z = 10, style, className, children }: LayerProps): ReactNode {
  const classes = className ? "gf-layer " + className : "gf-layer";
  return (
    <div className={classes} style={{ ...style, zIndex: z }}>
      {children}
    </div>
  );
}

/** Positions its children against one stage edge. */
export function Anchor({ to, inset = "md", children }: AnchorProps): ReactNode {
  return (
    <div className={"gf-anchor gf-anchor-" + to} style={styleVars({ "--gf-anchor-inset": spaceVar(inset) })}>
      {children}
    </div>
  );
}

/** Generic box primitive. */
export function Box({
  padding = "none",
  margin = "none",
  background,
  radius = "none",
  border,
  shadow = "none",
  width,
  height,
  children,
}: BoxProps): ReactNode {
  return (
    <div
      className="gf-box"
      style={styleVars({
        "--gf-box-padding": spaceVar(padding),
        "--gf-box-margin": spaceVar(margin),
        "--gf-box-bg": background === undefined || background === "transparent" ? "transparent" : colorVar(background),
        "--gf-box-radius": radiusVar(radius),
        "--gf-box-border": border === false || border === undefined ? "transparent" : colorVar(border),
        "--gf-box-shadow": shadowVar(shadow),
        "--gf-box-width": typeof width === "number" ? width + "px" : width,
        "--gf-box-height": typeof height === "number" ? height + "px" : height,
      })}
    >
      {children}
    </div>
  );
}

/** Flex layout. */
export function Stack({
  direction = "column",
  gap = "md",
  align = "stretch",
  justify = "start",
  wrap = false,
  children,
}: StackProps): ReactNode {
  return (
    <div
      className="gf-stack"
      data-direction={direction}
      data-align={align}
      data-justify={justify}
      style={styleVars({
        "--gf-stack-gap": spaceVar(gap),
        "--gf-stack-wrap": wrap ? "wrap" : "nowrap",
      })}
    >
      {children}
    </div>
  );
}

/** Stack with row defaults. */
export function Row({
  gap = "md",
  align = "center",
  justify = "start",
  wrap = false,
  children,
}: RowProps): ReactNode {
  return (
    <div
      className="gf-stack"
      data-direction="row"
      data-align={align}
      data-justify={justify}
      style={styleVars({
        "--gf-stack-gap": spaceVar(gap),
        "--gf-stack-wrap": wrap ? "wrap" : "nowrap",
      })}
    >
      {children}
    </div>
  );
}

/** Grid layout. Columns above 24 are clamped. */
export function Grid({ columns, rows, gap = "md", align = "stretch", children }: GridProps): ReactNode {
  const columnCount = typeof columns === "number" ? Math.min(Math.max(Math.trunc(columns), 1), 24) : columns;
  const rowCount = typeof rows === "number" ? Math.max(Math.trunc(rows), 1) : rows;
  return (
    <div
      className="gf-grid"
      data-align={align}
      data-rows={rowCount === undefined ? "0" : "1"}
      style={styleVars({
        "--gf-grid-columns": typeof columnCount === "number" ? String(columnCount) : undefined,
        "--gf-grid-template": typeof columnCount === "number" ? undefined : columnCount,
        "--gf-grid-rows": rowCount === undefined ? undefined : String(rowCount),
        "--gf-grid-gap": spaceVar(gap),
      })}
    >
      {children}
    </div>
  );
}

/** Flexible gap. */
export function Spacer({ size = "md", grow = false }: SpacerProps): ReactNode {
  return (
    <div
      className="gf-spacer"
      style={styleVars({
        "--gf-spacer-size": spaceVar(size),
        "--gf-spacer-grow": grow ? "1" : "0",
      })}
    />
  );
}

/** Hairline separator. */
export function Divider({
  orientation = "horizontal",
  inset = "none",
  color = "border",
  thickness = 1,
}: DividerProps): ReactNode {
  return (
    <div
      className="gf-divider"
      data-orientation={orientation}
      style={styleVars({
        "--gf-divider-inset": spaceVar(inset),
        "--gf-divider-color": colorVar(color),
        "--gf-divider-thickness": thickness + "px",
      })}
    />
  );
}
