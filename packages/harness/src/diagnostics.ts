export type Severity = "error" | "warning" | "info";

export interface Diagnostic {
  code: string;
  severity: Severity;
  message: string;
  path?: string;
  line?: number;
  column?: number;
  expected?: string;
}

export function diagnostic(code: string, message: string, extra: Partial<Diagnostic> = {}): Diagnostic {
  const out: Diagnostic = { code, severity: extra.severity ?? "error", message };
  if (extra.path !== undefined) out.path = extra.path;
  if (extra.line !== undefined) out.line = extra.line;
  if (extra.column !== undefined) out.column = extra.column;
  if (extra.expected !== undefined) out.expected = extra.expected;
  return out;
}

export function hasErrors(diagnostics: readonly Diagnostic[]): boolean {
  return diagnostics.some((d) => d.severity === "error");
}

export function errorsOnly(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return diagnostics.filter((d) => d.severity === "error");
}
