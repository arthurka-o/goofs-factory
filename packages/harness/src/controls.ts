import ts from "typescript";

import { collectModuleConsts, evaluateJson, getNamedExport, type EvalContext } from "./ast";
import { canonicalJson, isJsonObject, type JsonValue } from "./canonical";
import { diagnostic, type Diagnostic } from "./diagnostics";
import { fingerprint } from "./hash";

import { CONTROL_ID_CONTINUATION, CONTROL_ID_INITIAL, CONTROL_KINDS, MAX_COLLECTION_ITEMS, MAX_COLLECTION_TEXT, MAX_CONTROLS, MAX_CONTROL_ID_LENGTH, MAX_CONTROL_OPTIONS, validControlId } from "./metadata.generated";
export { CONTROL_KINDS, MAX_CONTROLS, MAX_CONTROL_OPTIONS };
export type ControlKind = (typeof CONTROL_KINDS)[number];

export interface ControlDef {
  id: string;
  label?: string;
  kind: ControlKind;
  default?: JsonValue;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  group?: string;
  actionId?: string;
  actionLabel?: string;
  bindingId?: string;
  command?: string;
  reward?: string;
  cheer?: number;
}

export interface ControlsContract {
  controls: ControlDef[];
  fingerprint: string;
}

const CONTROL_ID_RULE =
  "[" + CONTROL_ID_INITIAL + "][" + CONTROL_ID_CONTINUATION + "]{0," + String(MAX_CONTROL_ID_LENGTH - 1) + "}";
function validId(value: unknown): value is string {
  return typeof value === "string" && validControlId(value);
}

function label(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 256;
}

function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) <= 1_000_000_000_000;
}

function fields(value: unknown, keys: string[]): value is Record<string, JsonValue> {
  return isJsonObject(value) && Object.keys(value).every(key => keys.includes(key));
}

const TRIGGER_AUDIENCES = [
  "Everyone", "Subscribers", "VIPs", "Moderators",
  "Subscribers or VIPs", "Subscribers or Moderators", "VIPs or Moderators",
  "Subscribers or VIPs or Moderators", "Nobody",
] as const;
type TriggerAudience = (typeof TRIGGER_AUDIENCES)[number];
const EDITABLE_COMMAND_PATTERN = /^![a-zA-Z0-9_]{1,32}$/;
const MAX_TRIGGER_COOLDOWN = 3600;
const MAX_CHEER_BITS = 1_000_000;

function validEditableCommand(value: unknown): value is string {
  return typeof value === "string" && EDITABLE_COMMAND_PATTERN.test(value);
}

function validAudience(value: unknown): value is TriggerAudience {
  return typeof value === "string" && (TRIGGER_AUDIENCES as readonly string[]).includes(value);
}

function validTriggerCooldown(value: unknown): value is number {
  return integer(value) && value >= 0 && value <= MAX_TRIGGER_COOLDOWN;
}

function validCheerBits(value: unknown): value is number {
  return integer(value) && value >= 1 && value <= MAX_CHEER_BITS;
}

interface BindingPlanBase {
  id: string;
  values: Record<string, JsonValue>;
}

interface StaticCommandPlan extends BindingPlanBase {
  kind: "command";
  command: string;
}

interface EditableCommandPlan extends BindingPlanBase {
  kind: "editableCommand";
  command: string;
  enabled: boolean;
  cooldown: number;
  globalCooldown: number;
  audience: TriggerAudience;
}

interface RewardPlan extends BindingPlanBase {
  kind: "reward";
  reward: string;
  editable: boolean;
}

interface CheerPlan extends BindingPlanBase {
  kind: "cheer";
  cheer: number;
  enabled: boolean;
}

type BindingPlan = StaticCommandPlan | EditableCommandPlan | RewardPlan | CheerPlan;

// Reject the product before expanding: authoring input is untrusted.
function expandActions(raw: JsonValue | undefined, controls: ControlDef[], seen: Set<string>): string | undefined {
  if (!Array.isArray(raw)) return "Export actions as a static array";
  const actions = new Set<string>();
  const bindings = new Set<string>();
  const claim = (id: string): boolean => {
    if (seen.has(id) || !validControlId(id)) return false;
    seen.add(id);
    return true;
  };
  for (const action of raw) {
    if (!fields(action, ["id", "label", "parameters", "bindings"]) || !validId(action.id) || !label(action.label)) {
      return "Each action needs a valid id and label, parameters and bindings";
    }
    const { id: actionId, label: actionLabel, parameters, bindings: triggers } = action;
    if (actions.has(actionId)) return "Duplicate action: " + actionId;
    actions.add(actionId);
    if (!Array.isArray(parameters) || !parameters.length || !Array.isArray(triggers) || !triggers.length) {
      return actionId + ": supply non-empty parameters and bindings. For a fixed chat command, omit this action and handle the message in logic.ts.";
    }
    const params = new Map<string, { label: string; min: number; max: number; initial: number }>();
    for (const p of parameters) {
      if (!fields(p, ["id", "label", "min", "max", "default"]) || !validId(p.id) || !label(p.label)) {
        return actionId + ": expected parameter id, label, min, max and default";
      }
      if (params.has(p.id)) return actionId + ": duplicate parameter " + p.id;
      const { min, max, default: initial } = p;
      if (!integer(min) || !integer(max) || !integer(initial) || min >= max || initial < min || initial > max) {
        return actionId + "." + p.id + ": use integer min < max and a default in range";
      }
      params.set(p.id, { label: p.label, min, max, initial });
    }
    const plans: BindingPlan[] = [];
    for (const b of triggers) {
      if (!isJsonObject(b) || !validId(b.id)) {
        return actionId + ": expected binding id, trigger and optional values";
      }
      if (bindings.has(b.id)) return "Duplicate binding: " + b.id;
      bindings.add(b.id);
      let kind: BindingPlan["kind"];
      if (Object.hasOwn(b, "cheer")) kind = "cheer";
      else if (Object.hasOwn(b, "reward") && !Object.hasOwn(b, "command")) kind = "reward";
      else if (b.editable === true) kind = "editableCommand";
      else kind = "command";
      const editableReward = kind === "reward" && b.editable === true;
      const allowed = kind === "cheer" ? ["id", "cheer", "enabled", "values"]
        : kind === "editableCommand" ? ["id", "command", "editable", "enabled", "cooldown", "globalCooldown", "audience", "values"]
        : kind === "reward" ? (editableReward ? ["id", "reward", "editable", "values"] : ["id", "reward", "values"])
        : ["id", "command", "values"];
      if (!Object.keys(b).every(key => allowed.includes(key))) return b.id + ": invalid binding fields for " + kind;
      const values = b.values === undefined ? {} : b.values;
      if (!isJsonObject(values) || Object.keys(values).some(key => !params.has(key))) {
        return b.id + ": values must map declared parameter ids to integers";
      }
      if (kind === "cheer") {
        if (!validCheerBits(b.cheer)) return b.id + ": cheer must be an integer from 1 to " + MAX_CHEER_BITS;
        const enabled = b.enabled === undefined ? true : b.enabled;
        if (typeof enabled !== "boolean") return b.id + ": enabled must be a boolean";
        plans.push({ id: b.id, kind, cheer: b.cheer, enabled, values });
      } else if (kind === "editableCommand") {
        if (!validEditableCommand(b.command)) return b.id + ": command must match !name with 1-32 letters, digits or underscores";
        const enabled = b.enabled === undefined ? true : b.enabled;
        if (typeof enabled !== "boolean") return b.id + ": enabled must be a boolean";
        const cooldown = b.cooldown === undefined ? 0 : b.cooldown;
        if (!validTriggerCooldown(cooldown)) return b.id + ": cooldown must be an integer from 0 to " + MAX_TRIGGER_COOLDOWN;
        const globalCooldown = b.globalCooldown === undefined ? 0 : b.globalCooldown;
        if (!validTriggerCooldown(globalCooldown)) return b.id + ": globalCooldown must be an integer from 0 to " + MAX_TRIGGER_COOLDOWN;
        const audience = b.audience === undefined ? "Everyone" : b.audience;
        if (!validAudience(audience)) return b.id + ": use Everyone, Nobody or one or more of Subscribers, VIPs, Moderators in that order joined with or";
        plans.push({ id: b.id, kind, command: b.command, enabled, cooldown, globalCooldown, audience, values });
      } else if (kind === "reward") {
        if (!label(b.reward)) return b.id + ": specify a reward";
        plans.push({ id: b.id, kind, reward: b.reward, editable: editableReward, values });
      } else {
        if (!label(b.command)) return b.id + ": specify a command";
        plans.push({ id: b.id, kind, command: b.command, values });
      }
    }
    let actionControls = 0;
    for (const plan of plans) {
      actionControls += params.size + (plan.kind === "editableCommand" ? 5 : plan.kind === "cheer" ? 2 : plan.kind === "reward" && plan.editable ? 2 : 0);
    }
    if (controls.length + actionControls > MAX_CONTROLS) {
      return actionId + ": controls and bound arguments together exceed " + MAX_CONTROLS;
    }
    for (const plan of plans) {
      const source: Pick<ControlDef, "command" | "reward" | "cheer"> =
        plan.kind === "cheer" ? { cheer: plan.cheer }
          : plan.kind === "reward" ? { reward: plan.reward }
            : { command: plan.command };
      for (const [key, p] of params) {
        const id = plan.id + "_" + key;
        if (!claim(id)) return "Invalid or duplicate control id: " + id;
        const value = Object.hasOwn(plan.values, key) ? plan.values[key] : p.initial;
        if (!integer(value) || value < p.min || value > p.max) {
          return id + ": expected an integer from " + p.min + " to " + p.max;
        }
        controls.push({
          id, kind: "slider", group: "ready.argument", label: p.label,
          min: p.min, max: p.max, step: 1, default: value,
          actionId, actionLabel, bindingId: plan.id, ...source,
        });
      }
      if (plan.kind === "editableCommand") {
        const meta = { actionId, actionLabel, bindingId: plan.id, command: plan.command };
        const triggerDefs: ControlDef[] = [
          { id: plan.id + "_enabled", kind: "toggle", group: "ready.trigger", label: "Enabled", default: plan.enabled, ...meta },
          { id: plan.id + "_command", kind: "text", group: "ready.trigger", label: "Command", default: plan.command, ...meta },
          { id: plan.id + "_audience", kind: "select", group: "ready.trigger", label: "Audience", options: [...TRIGGER_AUDIENCES], default: plan.audience, ...meta },
          { id: plan.id + "_cooldown", kind: "slider", group: "ready.trigger", label: "Cooldown (seconds)", min: 0, max: MAX_TRIGGER_COOLDOWN, step: 1, default: plan.cooldown, ...meta },
          { id: plan.id + "_global_cooldown", kind: "slider", group: "ready.trigger", label: "Global cooldown (seconds)", min: 0, max: MAX_TRIGGER_COOLDOWN, step: 1, default: plan.globalCooldown, ...meta },
        ];
        for (const def of triggerDefs) {
          if (!claim(def.id)) return "Invalid or duplicate control id: " + def.id;
          controls.push(def);
        }
      } else if (plan.kind === "cheer") {
        const meta = { actionId, actionLabel, bindingId: plan.id, cheer: plan.cheer };
        const triggerDefs: ControlDef[] = [
          { id: plan.id + "_enabled", kind: "toggle", group: "ready.trigger", label: "Enabled", default: plan.enabled, ...meta },
          { id: plan.id + "_bits", kind: "slider", group: "ready.trigger", label: "Cheer bits", min: 1, max: MAX_CHEER_BITS, step: 1, default: plan.cheer, ...meta },
        ];
        for (const def of triggerDefs) {
          if (!claim(def.id)) return "Invalid or duplicate control id: " + def.id;
          controls.push(def);
        }
      } else if (plan.kind === "reward" && plan.editable) {
        const meta = { actionId, actionLabel, bindingId: plan.id, reward: plan.reward };
        const triggerDefs: ControlDef[] = [
          { id: plan.id + "_reward_id", kind: "text", group: "ready.trigger", label: "Reward ID", default: "", ...meta },
          { id: plan.id + "_reward_title", kind: "text", group: "ready.trigger", label: "Reward title", default: plan.reward, ...meta },
        ];
        for (const def of triggerDefs) {
          if (!claim(def.id)) return "Invalid or duplicate control id: " + def.id;
          controls.push(def);
        }
      }
    }
  }
}

function normalizeKind(raw: string): { kind: ControlKind; renamed?: string } {
  if (raw === "number") return { kind: "slider", renamed: "slider" };
  if (raw === "input") return { kind: "text", renamed: "text" };
  if (CONTROL_KINDS.includes(raw as ControlKind)) return { kind: raw as ControlKind };
  return { kind: "slider" };
}

export function extractControls(
  sf: ts.SourceFile,
  filePath: string,
): { contract?: ControlsContract; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const consts = collectModuleConsts(sf);
  const context: EvalContext = { consts, depth: 0 };

  let raw: JsonValue | undefined;
  for (const name of ["controls", "controlDefs", "default"]) {
    const expression = getNamedExport(sf, name);
    if (!expression) continue;
    const value = evaluateJson(expression, context);
    if (value !== undefined) {
      raw = value;
      break;
    }
  }
  if (raw === undefined) {
    diagnostics.push(
      diagnostic("controls_missing", "controls.ts must export a static controls array", {
        path: filePath,
        expected: "export const controls = [{ id, kind, ... }]",
      }),
    );
    return { diagnostics };
  }

  let list: JsonValue[] | undefined;
  if (Array.isArray(raw)) list = raw;
  else if (isJsonObject(raw) && Array.isArray(raw["controls"])) list = raw["controls"] as JsonValue[];

  if (!list) {
    diagnostics.push(
      diagnostic("controls_shape", "controls must be an array of control definitions", {
        path: filePath,
        expected: "ControlDef[]",
      }),
    );
    return { diagnostics };
  }

  if (list.length > MAX_CONTROLS) {
    diagnostics.push(
      diagnostic("controls_size", "controls list has more than " + MAX_CONTROLS + " entries", {
        path: filePath,
        expected: "<= " + MAX_CONTROLS,
      }),
    );
  }

  const controls: ControlDef[] = [];
  const seen = new Set<string>();
  list.forEach((entry, index) => {
    if (!isJsonObject(entry)) {
      diagnostics.push(diagnostic("control_shape", "control definition must be an object", { path: filePath }));
      return;
    }
    const id = entry["id"];
    if (typeof id !== "string" || !validControlId(id)) {
      diagnostics.push(
        diagnostic("control_id", "control id must match " + CONTROL_ID_RULE, {
          path: filePath,
          expected: CONTROL_ID_RULE,
        }),
      );
      return;
    }
    if (seen.has(id)) {
      diagnostics.push(diagnostic("control_duplicate", "duplicate control id: " + id, { path: filePath }));
      return;
    }
    seen.add(id);

    const rawKind = entry["kind"];
    if (typeof rawKind !== "string") {
      diagnostics.push(
        diagnostic("control_kind", "control kind must be a string", {
          path: filePath,
          expected: CONTROL_KINDS.join(", "),
        }),
      );
      return;
    }
    const { kind, renamed } = normalizeKind(rawKind);
    if (renamed) {
      diagnostics.push(
        diagnostic("control_kind_renamed", "control kind '" + rawKind + "' was read as '" + renamed + "'", {
          path: filePath,
          severity: "warning",
          expected: CONTROL_KINDS.join(", "),
        }),
      );
    }

    const control: ControlDef = { id, kind };
    const label = entry["label"];
    if (typeof label === "string") control.label = label;
    const group = entry["group"];
    if (group === "ready.argument") {
      diagnostics.push(diagnostic("control_group", "Only actions generate ready.argument controls. Remove them from the controls array and declare action parameters instead.", { path: filePath }));
      return;
    }
    if (group === "ready.trigger") {
      diagnostics.push(diagnostic("control_group", "Only actions generate ready.trigger controls. Remove them from the controls array; handle fixed commands directly in logic.ts.", { path: filePath }));
      return;
    }
    if (typeof group === "string") control.group = group;
    const defaultValue = entry["default"];
    if (defaultValue !== undefined) control.default = defaultValue;

    if (kind === "collection") {
      const { min, max } = entry;
      if (group !== "ready.setting" || !integer(min) || !integer(max) ||
          min < 1 || min >= max || max > MAX_COLLECTION_ITEMS ||
          !Array.isArray(defaultValue) || defaultValue.length < min || defaultValue.length > max ||
          defaultValue.some(item => typeof item !== "string" || !item.trim() ||
            item.length > MAX_COLLECTION_TEXT || /[\r\n\0]/.test(item))) {
        diagnostics.push(diagnostic("control_collection",
          id + ": use ready.setting, whole counts 1 <= min < max <= " + MAX_COLLECTION_ITEMS +
          " and a default array in range with nonblank single-line strings up to " + MAX_COLLECTION_TEXT + " characters",
          { path: filePath }));
        return;
      }
      control.min = min;
      control.max = max;
    }

    if (kind === "slider") {
      const min = entry["min"];
      const max = entry["max"];
      if (typeof min !== "number" || typeof max !== "number") {
        diagnostics.push(
          diagnostic("control_bounds", "slider control needs numeric min and max", {
            path: filePath,
            expected: "min and max",
          }),
        );
        return;
      }
      if (min >= max) {
        diagnostics.push(diagnostic("control_bounds", "slider control needs min < max", { path: filePath }));
        return;
      }
      control.min = min;
      control.max = max;
      const step = entry["step"];
      if (typeof step === "number") control.step = step;
    }

    if (kind === "select") {
      const options = entry["options"];
      if (!Array.isArray(options) || options.length === 0) {
        diagnostics.push(
          diagnostic("control_options", "select control needs a non-empty options array", {
            path: filePath,
            expected: "options",
          }),
        );
        return;
      }
      if (options.length > MAX_CONTROL_OPTIONS) {
        diagnostics.push(
          diagnostic("control_options", "select control has more than " + MAX_CONTROL_OPTIONS + " options", {
            path: filePath,
            expected: "<= " + MAX_CONTROL_OPTIONS,
          }),
        );
        return;
      }
      if (options.some((option) => typeof option !== "string")) {
        diagnostics.push(diagnostic("control_options", "select options must be strings", { path: filePath }));
        return;
      }
      control.options = options as string[];
    }

    controls.push(control);
  });

  const actions = getNamedExport(sf, "actions");
  if (actions) {
    const error = expandActions(evaluateJson(actions, context), controls, seen);
    if (error) {
      diagnostics.push(diagnostic("action_invalid", error, { path: filePath }));
      return { diagnostics };
    }
  }

  const contract: ControlsContract = {
    controls,
    fingerprint: fingerprint(canonicalJson(controls as unknown as JsonValue)),
  };
  return { contract, diagnostics };
}
