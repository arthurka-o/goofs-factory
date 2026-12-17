import type { ColorToken, OverlayTokens, ThemeName, TokenPack } from "@goofs/goof-sdk/tokens";

/** Dark theme. The default of the overlay shell. */
export const defaultTokens: OverlayTokens = {
  color: {
    bg: "#161616",
    bgDeep: "#080808",
    surface: "#242424",
    surfaceAlt: "#2e2e2e",
    overlay: "#3a3a3a",
    text: "#fafafa",
    textMuted: "#aeaeae",
    textFaint: "#808080",
    textInverse: "#161616",
    accent: "#3b5cf6",
    accentText: "#a2bcff",
    accentHover: "#c3d4fd",
    border: "#ffffff1a",
    borderMuted: "#ffffff14",
    borderStrong: "#ffffff33",
    focus: "#a2bcff",
    ok: "#6bd586",
    warn: "#f2cf76",
    danger: "#f17471",
    info: "#7698fd",
    track: "#ffffff14",
  },
  font: {
    family: '"InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif',
    mono: '"OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace',
    size: { xs: 13, sm: 16, md: 20, lg: 28, xl: 40, xxl: 64, xxxl: 96, display: 144 },
    weight: { regular: 440, medium: 530, bold: 670 },
    lineHeight: { tight: 1.05, normal: 1.3, relaxed: 1.5 },
  },
  space: { none: 0, xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 64 },
  radius: { none: 0, xs: 2, sm: 4, md: 6, lg: 8, xl: 10, pill: 999 },
  shadow: {
    none: "none",
    sm: "0 0 0 0.5px #ffffff29, 0 1px 2px -1px #0000004d, 0 2px 4px #0000001a",
    lg: "0 0 0 0.5px #ffffff29, 0 8px 16px #00000029, 0 16px 32px #0000001a",
  },
  motion: {
    instantMs: 0,
    fastMs: 120,
    standardMs: 200,
    slowMs: 300,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
  },
  z: { scene: 0, content: 10, overlay: 20, veil: 30, debug: 40 },
  safeArea: { inset: 48 },
};

/** Light theme. Data packs ship their own maps on top of this one. */
export const lightTokens: OverlayTokens = {
  color: {
    bg: "#ffffff",
    bgDeep: "#fafafa",
    surface: "#fafafa",
    surfaceAlt: "#f2f2f2",
    overlay: "#eeeeee",
    text: "#161616",
    textMuted: "#5c5c5c",
    textFaint: "#808080",
    textInverse: "#ffffff",
    accent: "#3b5cf6",
    accentText: "#3b5cf6",
    accentHover: "#0b34f4",
    border: "#0000001a",
    borderMuted: "#00000014",
    borderStrong: "#00000033",
    focus: "#7698fd",
    ok: "#198b43",
    warn: "#cb9f34",
    danger: "#b82d35",
    info: "#3250df",
    track: "#00000014",
  },
  font: {
    family: '"InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif',
    mono: '"OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace',
    size: { xs: 13, sm: 16, md: 20, lg: 28, xl: 40, xxl: 64, xxxl: 96, display: 144 },
    weight: { regular: 440, medium: 530, bold: 670 },
    lineHeight: { tight: 1.05, normal: 1.3, relaxed: 1.5 },
  },
  space: { none: 0, xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 64 },
  radius: { none: 0, xs: 2, sm: 4, md: 6, lg: 8, xl: 10, pill: 999 },
  shadow: {
    none: "none",
    sm: "0 0 0 0.5px #0000001a, 0 1px 2px -1px #00000014, 0 2px 4px #0000000a",
    lg: "0 0 0 0.5px #0000001a, 0 8px 16px #00000014, 0 16px 32px #0000000a",
  },
  motion: {
    instantMs: 0,
    fastMs: 120,
    standardMs: 200,
    slowMs: 300,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
  },
  z: { scene: 0, content: 10, overlay: 20, veil: 30, debug: 40 },
  safeArea: { inset: 48 },
};

export const themes = { dark: defaultTokens, light: lightTokens };

export function themeTokens(name: ThemeName): OverlayTokens {
  return themes[name];
}

const TOKEN_GROUPS = ["color", "font", "space", "radius", "shadow", "motion", "z", "safeArea"] as const;

type TokenGroup = (typeof TOKEN_GROUPS)[number];

/** Unknown keys are rejected; missing keys fall back to the base theme. */
export function resolveTokens(pack: TokenPack, base: OverlayTokens = defaultTokens): OverlayTokens {
  if (typeof pack !== "object" || pack === null) return base;
  for (const key of Object.keys(pack)) {
    if (!TOKEN_GROUPS.includes(key as TokenGroup)) throw new Error("unknown token group: " + key);
  }
  const resolved: OverlayTokens = {
    ...base,
    color: { ...base.color },
    font: { ...base.font, size: { ...base.font.size }, weight: { ...base.font.weight }, lineHeight: { ...base.font.lineHeight } },
    space: { ...base.space },
    radius: { ...base.radius },
    shadow: { ...base.shadow },
    motion: { ...base.motion },
    z: { ...base.z },
    safeArea: { ...base.safeArea },
  };
  for (const group of TOKEN_GROUPS) {
    const patch = pack[group];
    if (!patch) continue;
    const target = resolved[group] as unknown as Record<string, unknown>;
    const source = patch as unknown as Record<string, unknown>;
    for (const key of Object.keys(source)) {
      if (!(key in target)) throw new Error("unknown token: " + group + "." + key);
      const value = source[key];
      if (value === undefined) continue;
      const current = target[key];
      if (
        typeof current === "object" &&
        current !== null &&
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(current)
      ) {
        target[key] = { ...(current as Record<string, unknown>), ...(value as Record<string, unknown>) };
      } else {
        target[key] = value;
      }
    }
  }
  return resolved;
}

export function kebabCase(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

export const CSS_VAR_PREFIX = "--gf";

/** CSS custom properties for a token set. The shell writes them on the iframe root. */
export function tokenCssVars(tokens: OverlayTokens): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [name, value] of Object.entries(tokens.color)) {
    vars[CSS_VAR_PREFIX + "-color-" + kebabCase(name)] = value;
  }
  for (const [name, value] of Object.entries(tokens.font.size)) {
    vars[CSS_VAR_PREFIX + "-font-size-" + kebabCase(name)] = value + "px";
  }
  for (const [name, value] of Object.entries(tokens.font.weight)) {
    vars[CSS_VAR_PREFIX + "-font-weight-" + kebabCase(name)] = String(value);
  }
  for (const [name, value] of Object.entries(tokens.font.lineHeight)) {
    vars[CSS_VAR_PREFIX + "-font-line-height-" + kebabCase(name)] = String(value);
  }
  vars[CSS_VAR_PREFIX + "-font-family"] = tokens.font.family;
  vars[CSS_VAR_PREFIX + "-font-mono"] = tokens.font.mono;
  for (const [name, value] of Object.entries(tokens.space)) {
    vars[CSS_VAR_PREFIX + "-space-" + kebabCase(name)] = value + "px";
  }
  for (const [name, value] of Object.entries(tokens.radius)) {
    vars[CSS_VAR_PREFIX + "-radius-" + kebabCase(name)] = value + "px";
  }
  for (const [name, value] of Object.entries(tokens.shadow)) {
    vars[CSS_VAR_PREFIX + "-shadow-" + kebabCase(name)] = value;
  }
  for (const [name, value] of Object.entries(tokens.motion)) {
    const key = name === "easing" ? "easing" : kebabCase(name).replace(/ms$/, "-ms");
    vars[CSS_VAR_PREFIX + "-motion-" + key] = String(value);
  }
  for (const [name, value] of Object.entries(tokens.z)) {
    vars[CSS_VAR_PREFIX + "-z-" + kebabCase(name)] = String(value);
  }
  vars[CSS_VAR_PREFIX + "-safe-area-inset"] = tokens.safeArea.inset + "px";
  return vars;
}

export function colorVar(token: ColorToken): string {
  return "var(" + CSS_VAR_PREFIX + "-color-" + kebabCase(token) + ")";
}
