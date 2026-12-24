//! Canonical host surface, panel and component metadata generated into TS, prompts and Rust.
//! Hand edits belong here; consumers import generated derivatives.

export const GOOF_API = 1

export interface HostBindingMeta {
  readonly id: string
  readonly integration: string
  readonly action: string
  readonly resource: string
  readonly outward: boolean
  readonly surface: boolean
}

export const HOST_ACTIONS = [
  "chat.send",
  "twitch.chat.read",
  "twitch.chat.send",
  "twitch.stream.read",
  "twitch.events.read",
  "twitch.poll.manage",
  "twitch.prediction.manage",
  "twitch.points.manage",
  "tts.speak",
  "llm.complete",
  "obs.state.read",
  "obs.scene.switch",
  "obs.input.write",
  "obs.filter.write",
  "obs.stream.stop",
  "scene.draw",
  "audio.play",
  "state.read",
  "state.write",
  "controls.update",
] as const

export const HOST_BINDINGS: readonly HostBindingMeta[] = [
  { id: "chat.send", integration: "chat", action: "chat.send", resource: "chat", outward: true, surface: true },
  { id: "twitch.chat.read", integration: "twitch", action: "twitch.chat.read", resource: "twitch/chat", outward: true, surface: true },
  { id: "twitch.chat.send", integration: "twitch", action: "twitch.chat.send", resource: "twitch/chat", outward: true, surface: true },
  { id: "twitch.stream.read", integration: "twitch", action: "twitch.stream.read", resource: "twitch/stream", outward: true, surface: true },
  { id: "twitch.events.read", integration: "twitch", action: "twitch.events.read", resource: "twitch/events", outward: true, surface: true },
  { id: "twitch.poll.manage", integration: "twitch", action: "twitch.poll.manage", resource: "twitch/poll", outward: true, surface: true },
  { id: "twitch.prediction.manage", integration: "twitch", action: "twitch.prediction.manage", resource: "twitch/prediction", outward: true, surface: true },
  { id: "twitch.points.manage", integration: "twitch", action: "twitch.points.manage", resource: "twitch/points", outward: true, surface: true },
  { id: "tts.speak", integration: "tts", action: "tts.speak", resource: "tts", outward: true, surface: true },
  { id: "llm.complete", integration: "llm", action: "llm.complete", resource: "llm", outward: true, surface: true },
  { id: "obs.state.read", integration: "obs", action: "obs.state.read", resource: "obs", outward: true, surface: true },
  { id: "obs.scene.switch", integration: "obs", action: "obs.scene.switch", resource: "obs/scene", outward: true, surface: true },
  { id: "obs.input.write", integration: "obs", action: "obs.input.write", resource: "obs/input", outward: true, surface: true },
  { id: "obs.filter.write", integration: "obs", action: "obs.filter.write", resource: "obs/filter", outward: true, surface: true },
  { id: "obs.stream.stop", integration: "obs", action: "obs.stream.stop", resource: "obs/stream", outward: true, surface: true },
  { id: "scene.draw", integration: "scene", action: "scene.draw", resource: "scene", outward: true, surface: true },
  { id: "scene.emit", integration: "scene", action: "scene.draw", resource: "scene", outward: true, surface: false },
  { id: "scene.batch", integration: "scene", action: "scene.draw", resource: "scene", outward: true, surface: false },
  { id: "audio.play", integration: "audio", action: "audio.play", resource: "audio", outward: true, surface: true },
  { id: "state.read", integration: "host", action: "state.read", resource: "state", outward: false, surface: true },
  { id: "state.write", integration: "host", action: "state.write", resource: "state", outward: false, surface: true },
  { id: "controls.update", integration: "host", action: "controls.update", resource: "controls", outward: false, surface: true },
]

export interface PanelNodeSpec {
  readonly kind: string
  readonly allowed: readonly string[]
  readonly required: readonly string[]
  readonly leaf: boolean
}

export const PANEL_NODE_KINDS = [
  "ui.screen",
  "ui.row",
  "ui.column",
  "ui.stack",
  "ui.card",
  "ui.text",
  "ui.stat",
  "ui.button",
  "ui.toggle",
  "ui.slider",
  "ui.select",
  "ui.input",
  "ui.badge",
  "ui.divider",
  "ui.spacer",
  "ui.scroll",
  "ui.tabs",
  "ui.list",
] as const

const panelNodes: readonly PanelNodeSpec[] = [
  { kind: "ui.screen", allowed: ["id", "title", "padding"], required: [], leaf: false },
  { kind: "ui.row", allowed: ["id", "gap", "align", "justify", "wrap"], required: [], leaf: false },
  { kind: "ui.column", allowed: ["id", "gap", "align", "justify"], required: [], leaf: false },
  { kind: "ui.stack", allowed: ["id", "gap", "align", "direction"], required: [], leaf: false },
  { kind: "ui.card", allowed: ["id", "title", "subtitle", "tone"], required: [], leaf: false },
  { kind: "ui.text", allowed: ["id", "value", "bind", "tone", "size"], required: [], leaf: true },
  { kind: "ui.stat", allowed: ["id", "label", "value", "bind", "unit", "tone"], required: ["label"], leaf: true },
  { kind: "ui.button", allowed: ["id", "label", "action", "variant", "tone", "value", "disabled", "image"], required: ["label", "action"], leaf: true },
  { kind: "ui.toggle", allowed: ["id", "label", "bind", "value", "tone", "action"], required: [], leaf: true },
  { kind: "ui.slider", allowed: ["id", "label", "bind", "min", "max", "step", "action"], required: [], leaf: true },
  { kind: "ui.select", allowed: ["id", "label", "bind", "options", "action"], required: [], leaf: true },
  { kind: "ui.input", allowed: ["id", "label", "bind", "placeholder", "value", "action"], required: [], leaf: true },
  { kind: "ui.badge", allowed: ["id", "label", "value", "bind", "tone"], required: [], leaf: true },
  { kind: "ui.divider", allowed: ["id", "orientation"], required: [], leaf: true },
  { kind: "ui.spacer", allowed: ["id", "size"], required: [], leaf: true },
  { kind: "ui.scroll", allowed: ["id", "height"], required: [], leaf: false },
  { kind: "ui.tabs", allowed: ["id", "tabs", "bind"], required: [], leaf: false },
  { kind: "ui.list", allowed: ["id", "items", "label", "bind", "repeat", "maxItems", "empty"], required: [], leaf: false },
]

export const PANEL_NODE_SPECS: readonly PanelNodeSpec[] = panelNodes.map(node => ({
  ...node, allowed: [...node.allowed, "visible"],
}))

export type ComponentCategory = "layout" | "typography" | "content" | "data" | "scene" | "media";

export interface ComponentCatalogEntry {
  readonly name: string
  readonly category: ComponentCategory
  readonly props: readonly string[]
  readonly description: string
}

export const COMPONENT_CATALOG: readonly ComponentCatalogEntry[] = [
  { name: "Stage", category: "layout", props: ["width", "height", "fit", "background", "safeArea", "children"], description: "Root scaling box for the stream canvas." },
  { name: "Layer", category: "layout", props: ["z", "style", "className", "children"], description: "Absolute full-bleed stacking layer." },
  { name: "Anchor", category: "layout", props: ["to", "inset", "children"], description: "Positions children against one stage edge." },
  { name: "Box", category: "layout", props: ["padding", "margin", "background", "radius", "border", "shadow", "width", "height", "children"], description: "Generic box primitive." },
  { name: "Stack", category: "layout", props: ["direction", "gap", "align", "justify", "wrap", "children"], description: "Flex layout." },
  { name: "Row", category: "layout", props: ["gap", "align", "justify", "wrap", "children"], description: "Row-oriented stack." },
  { name: "Grid", category: "layout", props: ["columns", "rows", "gap", "align", "children"], description: "Grid layout." },
  { name: "Spacer", category: "layout", props: ["size", "grow"], description: "Flexible gap." },
  { name: "Divider", category: "layout", props: ["orientation", "inset", "color", "thickness"], description: "Hairline separator." },
  { name: "Text", category: "typography", props: ["as", "size", "weight", "color", "align", "maxLines", "uppercase", "shadow", "tabular", "children"], description: "Text run." },
  { name: "Icon", category: "typography", props: ["name", "size", "color", "strokeWidth"], description: "16x16 line glyph." },
  { name: "Card", category: "content", props: ["padding", "radius", "background", "border", "shadow", "accentBar", "children"], description: "Raised surface." },
  { name: "Badge", category: "content", props: ["tone", "size", "children"], description: "Small tag." },
  { name: "Image", category: "content", props: ["asset", "alt", "fit", "width", "height", "radius", "children"], description: "Manifest asset image." },
  { name: "Avatar", category: "content", props: ["asset", "name", "size", "speaking", "ringColor", "fallbackColor", "children"], description: "Circular identity." },
  { name: "Stat", category: "data", props: ["label", "value", "delta", "suffix", "tone", "size", "children"], description: "Number with a label." },
  { name: "ProgressBar", category: "data", props: ["value", "max", "min", "tone", "showValue", "label", "animated", "size"], description: "Bounded progress track." },
  { name: "BarChart", category: "data", props: ["data", "max", "height", "showAxis", "children"], description: "DOM bar chart." },
  { name: "Sparkline", category: "data", props: ["values", "width", "height", "stroke", "fill", "min", "max", "children"], description: "Compact trend line." },
  { name: "Timer", category: "data", props: ["remainingMs", "totalMs", "label", "urgentBelowMs", "format", "paused"], description: "Logic-time countdown." },
  { name: "Scoreboard", category: "data", props: ["rows", "maxRows", "highlightFirst", "children"], description: "Ranked list." },
  { name: "KeyValue", category: "data", props: ["label", "value", "align", "children"], description: "Label and value pair." },
  { name: "ChatList", category: "content", props: ["messages", "max", "dense", "empty", "children"], description: "Chat tail." },
  { name: "List", category: "content", props: ["items", "dense", "empty", "maxItems", "children"], description: "Vertical list of rows." },
  { name: "Table", category: "content", props: ["columns", "rows", "empty", "maxRows", "children"], description: "Tabular rows." },
  { name: "SceneCanvas", category: "scene", props: ["sceneId", "fit", "z", "visible", "pointerEvents", "children"], description: "Placeholder rect for the privileged scene canvas." },
  { name: "SpriteLayer", category: "scene", props: ["sceneId", "count", "atlas", "blend", "children"], description: "Declarative sprite batch hint." },
  { name: "Confetti", category: "scene", props: ["preset", "count", "seed", "intensity", "children"], description: "Pure visual recipe." },
  { name: "AudioPlayer", category: "media", props: ["cue", "volume", "loop", "autoplay", "fadeMs", "onEnd", "children"], description: "Proxy to the host audio engine." },
  { name: "WebcamFrame", category: "media", props: ["source", "width", "height", "radius", "border", "mirror", "placeholder", "children"], description: "Camera feed behind a capability grant." },
  { name: "Drawing", category: "content", props: ["width", "height", "viewBox", "style", "children"], description: "SVG canvas for Shape and ArtText; coordinates default to pixels." },
  { name: "Shape", category: "content", props: ["kind", "x", "y", "rotate", "opacity", "fill", "stroke", "strokeWidth", "shadow", "width", "height", "radius", "r", "rx", "ry", "points", "innerR", "start", "sweep", "d"], description: "Inside Drawing: x/y set local origin (center for radial shapes). Arc degrees clockwise from top." },
  { name: "ArtText", category: "typography", props: ["x", "y", "rotate", "opacity", "fill", "stroke", "strokeWidth", "shadow", "size", "weight", "mono", "italic", "spacing", "anchor", "path", "children"], description: "Inside Drawing: baseline text with outer stroke and optional SVG path." },
  { name: "Motion", category: "layout", props: ["show", "trigger", "frames", "exit", "shake", "durationMs", "delayMs", "staggerMs", "index", "easing", "loop", "children"], description: "Animate children on mount or trigger change. Sequence frames {x,y,scale,rotate,opacity}; easing spring/out/inOut/linear, shake in px, delayMs + index * staggerMs. Keep mounted for show=false exit." },
  { name: "Particles", category: "content", props: ["trigger", "seed", "count", "durationMs", "x", "y", "angle", "spread", "speed", "gravity", "bounce", "attract", "size", "colors", "shape", "trail"], description: "Local particle burst. Change trigger to replay; false stops. Fractional x/y, clockwise degrees from right, pixel/second physics." },
]

export const STATE_KEYWORDS = [
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "default",
  "description",
  "title",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "nullable",
] as const;

export const STATE_TYPES = ["object", "array", "string", "number", "integer", "boolean", "null"] as const;

export const MAX_SCHEMA_PROPERTIES = 128;
export const MAX_SCHEMA_DEPTH = 12;
export const MAX_ENUM_ITEMS = 64;
export const MAX_STRING_LENGTH = 4096;
export const CONTROL_KINDS = ["slider", "toggle", "select", "button", "text", "collection"] as const;

export const MAX_COLLECTION_ITEMS = 64;
export const MAX_COLLECTION_TEXT = 128;
export const MAX_CONTROLS = 64;
export const MAX_CONTROL_OPTIONS = 64;
export const MAX_CONTROL_ID_LENGTH = 64;
export const CONTROL_ID_INITIAL = "abcdefghijklmnopqrstuvwxyz0123456789";
export const CONTROL_ID_CONTINUATION = "abcdefghijklmnopqrstuvwxyz0123456789_";
