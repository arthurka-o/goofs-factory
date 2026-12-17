export const ERROR_TAGS = [
  "bad_request",
  "not_found",
  "invalid_json",
  "invalid_manifest",
  "invalid_source",
  "missing_file",
  "missing_dependency",
  "unsupported",
  "type_error",
  "lint_failed",
  "bundle_failed",
  "panel_invalid",
  "cancelled",
  "timeout",
  "io_error",
  "internal",
] as const;

export type ErrorTag = (typeof ERROR_TAGS)[number];

export interface RpcError {
  tag: ErrorTag;
  message: string;
  path?: string;
  expected?: string;
  retryable: boolean;
  logRef?: string;
}

export interface SidecarErrorOptions {
  path?: string;
  expected?: string;
  retryable?: boolean;
}

export class SidecarError extends Error {
  readonly tag: ErrorTag;
  readonly path?: string;
  readonly expected?: string;
  readonly retryable: boolean;

  constructor(tag: ErrorTag, message: string, options: SidecarErrorOptions = {}) {
    super(message);
    this.name = "SidecarError";
    this.tag = tag;
    this.path = options.path;
    this.expected = options.expected;
    this.retryable = options.retryable ?? false;
  }

  toRpc(logRef?: string): RpcError {
    const out: RpcError = { tag: this.tag, message: this.message, retryable: this.retryable };
    if (this.path !== undefined) out.path = this.path;
    if (this.expected !== undefined) out.expected = this.expected;
    if (logRef !== undefined) out.logRef = logRef;
    return out;
  }
}

export function asRpcError(error: unknown, logRef?: string): RpcError {
  if (error instanceof SidecarError) return error.toRpc(logRef);
  const message = error instanceof Error ? error.message : String(error);
  const out: RpcError = { tag: "internal", message, retryable: false };
  if (logRef !== undefined) out.logRef = logRef;
  return out;
}
