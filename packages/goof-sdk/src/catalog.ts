/** Canonical component catalog. The overlay implementation and the host metadata read this list. */
export type ComponentCategory = "layout" | "typography" | "content" | "data" | "scene" | "media";

export type ComponentName =
  | "Stage"
  | "Layer"
  | "Anchor"
  | "Box"
  | "Stack"
  | "Row"
  | "Grid"
  | "Spacer"
  | "Divider"
  | "Text"
  | "Icon"
  | "Card"
  | "Badge"
  | "Image"
  | "Avatar"
  | "Stat"
  | "ProgressBar"
  | "BarChart"
  | "Sparkline"
  | "Timer"
  | "ChatList"
  | "List"
  | "Table"
  | "KeyValue"
  | "Scoreboard"
  | "SceneCanvas"
  | "SpriteLayer"
  | "Confetti"
  | "AudioPlayer"
  | "WebcamFrame";

export interface ComponentCatalogEntry {
  readonly name: ComponentName;
  readonly category: ComponentCategory;
  readonly props: readonly string[];
  readonly description: string;
}

export const componentCatalog: readonly ComponentCatalogEntry[] = [
  {
    name: "Stage",
    category: "layout",
    props: ["width", "height", "fit", "background", "safeArea", "children"],
    description: "Root scaling box for the stream canvas.",
  },
  {
    name: "Layer",
    category: "layout",
    props: ["z", "style", "className", "children"],
    description: "Absolute full-bleed stacking layer.",
  },
  {
    name: "Anchor",
    category: "layout",
    props: ["to", "inset", "children"],
    description: "Positions children against one stage edge.",
  },
  {
    name: "Box",
    category: "layout",
    props: ["padding", "margin", "background", "radius", "border", "shadow", "width", "height", "children"],
    description: "Generic box primitive.",
  },
  {
    name: "Stack",
    category: "layout",
    props: ["direction", "gap", "align", "justify", "wrap", "children"],
    description: "Flex layout.",
  },
  {
    name: "Row",
    category: "layout",
    props: ["gap", "align", "justify", "wrap", "children"],
    description: "Row-oriented stack.",
  },
  {
    name: "Grid",
    category: "layout",
    props: ["columns", "rows", "gap", "align", "children"],
    description: "Grid layout.",
  },
  {
    name: "Spacer",
    category: "layout",
    props: ["size", "grow"],
    description: "Flexible gap.",
  },
  {
    name: "Divider",
    category: "layout",
    props: ["orientation", "inset", "color", "thickness"],
    description: "Hairline separator.",
  },
  {
    name: "Text",
    category: "typography",
    props: ["as", "size", "weight", "color", "align", "maxLines", "uppercase", "shadow", "tabular", "children"],
    description: "Text run.",
  },
  {
    name: "Icon",
    category: "typography",
    props: ["name", "size", "color", "strokeWidth"],
    description: "16x16 line glyph.",
  },
  {
    name: "Card",
    category: "content",
    props: ["padding", "radius", "background", "border", "shadow", "accentBar", "children"],
    description: "Raised surface.",
  },
  {
    name: "Badge",
    category: "content",
    props: ["tone", "size", "children"],
    description: "Small tag.",
  },
  {
    name: "Image",
    category: "content",
    props: ["asset", "alt", "fit", "width", "height", "radius", "children"],
    description: "Manifest asset image.",
  },
  {
    name: "Avatar",
    category: "content",
    props: ["asset", "name", "size", "speaking", "ringColor", "fallbackColor", "children"],
    description: "Circular identity.",
  },
  {
    name: "Stat",
    category: "data",
    props: ["label", "value", "delta", "suffix", "tone", "size", "children"],
    description: "Number with a label.",
  },
  {
    name: "ProgressBar",
    category: "data",
    props: ["value", "max", "min", "tone", "showValue", "label", "animated", "size"],
    description: "Bounded progress track.",
  },
  {
    name: "BarChart",
    category: "data",
    props: ["data", "max", "height", "showAxis", "children"],
    description: "DOM bar chart.",
  },
  {
    name: "Sparkline",
    category: "data",
    props: ["values", "width", "height", "stroke", "fill", "min", "max", "children"],
    description: "Compact trend line.",
  },
  {
    name: "Timer",
    category: "data",
    props: ["remainingMs", "totalMs", "label", "urgentBelowMs", "format", "paused"],
    description: "Logic-time countdown.",
  },
  {
    name: "Scoreboard",
    category: "data",
    props: ["rows", "maxRows", "highlightFirst", "children"],
    description: "Ranked list.",
  },
  {
    name: "KeyValue",
    category: "data",
    props: ["label", "value", "align", "children"],
    description: "Label and value pair.",
  },
  {
    name: "ChatList",
    category: "content",
    props: ["messages", "max", "dense", "empty", "children"],
    description: "Chat tail.",
  },
  {
    name: "List",
    category: "content",
    props: ["items", "dense", "empty", "maxItems", "children"],
    description: "Vertical list of rows.",
  },
  {
    name: "Table",
    category: "content",
    props: ["columns", "rows", "empty", "maxRows", "children"],
    description: "Tabular rows.",
  },
  {
    name: "SceneCanvas",
    category: "scene",
    props: ["sceneId", "fit", "z", "visible", "pointerEvents", "children"],
    description: "Placeholder rect for the privileged scene canvas.",
  },
  {
    name: "SpriteLayer",
    category: "scene",
    props: ["sceneId", "count", "atlas", "blend", "children"],
    description: "Declarative sprite batch hint.",
  },
  {
    name: "Confetti",
    category: "scene",
    props: ["preset", "count", "seed", "intensity", "children"],
    description: "Pure visual recipe.",
  },
  {
    name: "AudioPlayer",
    category: "media",
    props: ["cue", "volume", "loop", "autoplay", "fadeMs", "onEnd", "children"],
    description: "Proxy to the host audio engine.",
  },
  {
    name: "WebcamFrame",
    category: "media",
    props: ["source", "width", "height", "radius", "border", "mirror", "placeholder", "children"],
    description: "Camera feed behind a capability grant.",
  },
];

export const componentNames: readonly ComponentName[] = componentCatalog.map((entry) => entry.name);

export function catalogEntry(name: string): ComponentCatalogEntry | undefined {
  return componentCatalog.find((entry) => entry.name === name);
}

export function catalogByCategory(category: ComponentCategory): readonly ComponentCatalogEntry[] {
  return componentCatalog.filter((entry) => entry.category === category);
}
