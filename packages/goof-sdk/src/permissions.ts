/** Permission surface. The host capability gate is authoritative at every outward binding call. */
export type IntegrationId =
  | "twitch"
  | "tts"
  | "llm"
  | "obs"
  | "host"
  | "audio"
  | "scene"
  | "workspace";

export type PermissionEffect = "allow" | "ask" | "deny";

export interface PermissionRule {
  readonly action: string;
  readonly resource: string;
  readonly effect: PermissionEffect;
}

export interface PermissionRequest {
  readonly integration: IntegrationId;
  readonly action: string;
  readonly resource?: string;
  readonly reason?: string;
}

export interface PermissionGrant {
  readonly request: PermissionRequest;
  readonly effect: PermissionEffect;
  readonly decidedAtMs: number;
}

export interface PermissionManifest {
  readonly integrations: readonly IntegrationId[];
  readonly rules: readonly PermissionRule[];
}

/** Strongest effect wins: deny beats ask beats allow. */
export const PERMISSION_EFFECT_STRENGTH: readonly PermissionEffect[] = ["deny", "ask", "allow"];

export function effectStrength(effect: PermissionEffect): number {
  const index = PERMISSION_EFFECT_STRENGTH.indexOf(effect);
  return index < 0 ? PERMISSION_EFFECT_STRENGTH.length : index;
}

/** Fails closed: an unmatched action resolves to `deny`. */
export function resolvePermissionEffect(
  rules: readonly PermissionRule[],
  action: string,
  resource: string,
): PermissionEffect {
  let best: PermissionEffect | undefined;
  for (const rule of rules) {
    if (rule.action !== action && rule.action !== "*") continue;
    if (rule.resource !== resource && rule.resource !== "*") continue;
    if (best === undefined || effectStrength(rule.effect) < effectStrength(best)) best = rule.effect;
  }
  return best ?? "deny";
}
