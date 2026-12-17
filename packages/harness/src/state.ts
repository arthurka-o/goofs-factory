import ts from "typescript";

import { evaluateJson, collectModuleConsts, getNamedExport, unwrapExpression, type EvalContext } from "./ast";
import { canonicalJson, isJsonObject, type JsonValue } from "./canonical";
import { diagnostic, type Diagnostic } from "./diagnostics";
import { fingerprint } from "./hash";

export const STATE_SCHEMA_KEYWORDS = new Set([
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
]);

export const SCHEMA_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);

export const MAX_SCHEMA_PROPERTIES = 128;
export const MAX_SCHEMA_DEPTH = 12;
export const MAX_ENUM_ITEMS = 64;
export const MAX_STRING_LENGTH = 4096;

export interface StateContract {
  id?: string;
  schema: JsonValue;
  fingerprint: string;
}

function validateSchemaNode(node: JsonValue, path: string, depth: number, diagnostics: Diagnostic[]): void {
  if (depth > MAX_SCHEMA_DEPTH) {
    diagnostics.push(diagnostic("state_schema_depth", "state schema is nested too deeply", { path }));
    return;
  }
  if (!isJsonObject(node)) {
    diagnostics.push(diagnostic("state_schema_shape", "state schema nodes must be objects", { path }));
    return;
  }
  for (const key of Object.keys(node)) {
    if (!STATE_SCHEMA_KEYWORDS.has(key)) {
      diagnostics.push(
        diagnostic("state_schema_keyword", "unknown state schema keyword: " + key, {
          path,
          expected: Array.from(STATE_SCHEMA_KEYWORDS).sort().join(", "),
        }),
      );
    }
  }
  const type = node["type"];
  if (typeof type === "string" && !SCHEMA_TYPES.has(type)) {
    diagnostics.push(
      diagnostic("state_schema_type", "unknown schema type: " + type, {
        path,
        expected: Array.from(SCHEMA_TYPES).sort().join(", "),
      }),
    );
  }
  if (type === "object" || node["properties"] !== undefined) {
    const properties = node["properties"];
    if (properties !== undefined) {
      if (!isJsonObject(properties)) {
        diagnostics.push(diagnostic("state_schema_shape", "properties must be an object", { path }));
      } else {
        const keys = Object.keys(properties);
        if (keys.length > MAX_SCHEMA_PROPERTIES) {
          diagnostics.push(
            diagnostic("state_schema_size", "state schema has more than " + MAX_SCHEMA_PROPERTIES + " properties", {
              path,
              expected: "<= " + MAX_SCHEMA_PROPERTIES,
            }),
          );
        }
        for (const key of keys) {
          validateSchemaNode(properties[key] as JsonValue, path + "." + key, depth + 1, diagnostics);
        }
      }
    }
    const required = node["required"];
    if (required !== undefined) {
      if (!Array.isArray(required) || required.some((item) => typeof item !== "string")) {
        diagnostics.push(diagnostic("state_schema_shape", "required must be an array of strings", { path }));
      }
    }
    const additional = node["additionalProperties"];
    if (additional !== undefined && additional !== false) {
      diagnostics.push(
        diagnostic("state_schema_additional", "additionalProperties must be false in generated state schemas", {
          path,
          expected: "false",
        }),
      );
    }
  }
  if (type === "array") {
    const items = node["items"];
    if (items !== undefined) validateSchemaNode(items, path + "[]", depth + 1, diagnostics);
  }
  const enumeration = node["enum"];
  if (enumeration !== undefined) {
    if (!Array.isArray(enumeration)) {
      diagnostics.push(diagnostic("state_schema_shape", "enum must be an array", { path }));
    } else if (enumeration.length > MAX_ENUM_ITEMS) {
      diagnostics.push(
        diagnostic("state_schema_size", "enum has more than " + MAX_ENUM_ITEMS + " items", {
          path,
          expected: "<= " + MAX_ENUM_ITEMS,
        }),
      );
    }
  }
  for (const key of ["description", "title"] as const) {
    const value = node[key];
    if (typeof value === "string" && value.length > MAX_STRING_LENGTH) {
      diagnostics.push(diagnostic("state_schema_size", key + " is longer than the allowed length", { path }));
    }
  }
}

export function extractStateContract(
  sf: ts.SourceFile,
  filePath: string,
): { contract?: StateContract; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const consts = collectModuleConsts(sf);
  const context: EvalContext = { consts, depth: 0 };

  let raw: JsonValue | undefined;
  for (const name of ["stateContract", "state", "default"]) {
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
      diagnostic("state_contract_missing", "state.ts must export a static stateContract object", {
        path: filePath,
        expected: "export const stateContract = { schema: { type: 'object', properties: {...} } }",
      }),
    );
    return { diagnostics };
  }
  if (!isJsonObject(raw)) {
    diagnostics.push(diagnostic("state_contract_shape", "stateContract must be an object", { path: filePath }));
    return { diagnostics };
  }

  let schema: JsonValue | undefined;
  let id: string | undefined;
  const nested = raw["schema"];
  if (isJsonObject(nested)) {
    schema = nested;
    const nestedId = raw["id"];
    if (nestedId !== undefined) {
      if (typeof nestedId !== "string") {
        diagnostics.push(diagnostic("state_contract_id", "stateContract.id must be a string", { path: filePath }));
      } else {
        id = nestedId;
      }
    }
  } else if (raw["type"] !== undefined || raw["properties"] !== undefined) {
    schema = raw;
  }

  if (schema === undefined) {
    diagnostics.push(
      diagnostic("state_contract_shape", "stateContract must carry a schema object", {
        path: filePath,
        expected: "stateContract.schema",
      }),
    );
    return { diagnostics };
  }

  validateSchemaNode(schema, filePath, 0, diagnostics);

  const contract: StateContract = {
    schema,
    fingerprint: fingerprint(canonicalJson(schema)),
  };
  if (id !== undefined) contract.id = id;
  return { contract, diagnostics };
}
