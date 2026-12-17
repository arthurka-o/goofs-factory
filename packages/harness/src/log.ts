export interface Logger {
  log(level: "debug" | "info" | "warn" | "error", message: string, fields?: Record<string, unknown>): void;
}

function formatField(value: unknown): string {
  if (typeof value === "string") return value.includes(" ") ? JSON.stringify(value) : value;
  if (value === undefined) return "undefined";
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function createLogger(correlationId: string): Logger {
  return {
    log(level, message, fields) {
      const parts = ["[" + correlationId + "]", level.toUpperCase(), message];
      if (fields) {
        for (const key of Object.keys(fields).sort()) parts.push(key + "=" + formatField(fields[key]));
      }
      process.stderr.write(parts.join(" ") + "\n");
    },
  };
}
