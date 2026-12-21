import ts from "typescript";

import { collectModuleConsts, evaluateJson, getNamedExport, type EvalContext } from "./ast";
import { canonicalJson, isJsonObject, type JsonValue } from "./canonical";
import { diagnostic, type Diagnostic } from "./diagnostics";
import { fingerprint } from "./hash";

import { CONTROL_ID_CONTINUATION, CONTROL_ID_INITIAL, CONTROL_KINDS, MAX_CONTROLS, MAX_CONTROL_ID_LENGTH, MAX_CONTROL_OPTIONS, validControlId } from "./metadata.generated";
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
}

export interface ControlsContract {
  controls: ControlDef[];
  fingerprint: string;
}

const CONTROL_ID_RULE =
  "[" + CONTROL_ID_INITIAL + "][" + CONTROL_ID_CONTINUATION + "]{0," + String(MAX_CONTROL_ID_LENGTH - 1) + "}";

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
    if (typeof group === "string") control.group = group;
    const defaultValue = entry["default"];
    if (defaultValue !== undefined) control.default = defaultValue;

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

  const contract: ControlsContract = {
    controls,
    fingerprint: fingerprint(canonicalJson(controls as unknown as JsonValue)),
  };
  return { contract, diagnostics };
}
