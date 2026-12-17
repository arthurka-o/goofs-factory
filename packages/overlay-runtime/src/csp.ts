import type { ThemeTokens } from "./protocol.js";

/**
 * The trusted shell document policy; the desktop server sends it as a response header.
 * The view iframe is a srcdoc document and inherits this policy, so the per-mount nonce must
 * also appear here when the view bundle runs as inline script.
 */
export function shellCsp(websocketPort?: number, nonce?: string): string {
  const connect =
    websocketPort === undefined
      ? "connect-src 'self';"
      : "connect-src 'self' ws://127.0.0.1:" + websocketPort + ";";
  const script = nonce ? "script-src 'self' 'nonce-" + nonce + "';" : "script-src 'self';";
  return [
    "default-src 'none';",
    script,
    "style-src 'self' 'unsafe-inline';",
    "img-src 'self' data: blob:;",
    "media-src 'self' blob:;",
    connect,
    "frame-src 'self';",
    "base-uri 'none';",
    "form-action 'none';",
    "object-src 'none';",
    "frame-ancestors 'none';",
  ].join(" ");
}

/** The view document policy; it is inlined as a meta tag in the sandboxed document. */
export function viewCsp(nonce: string, asHeader = false): string {
  return [
    "default-src 'none';",
    "script-src 'nonce-" + nonce + "';",
    "style-src 'unsafe-inline';",
    "img-src data: blob:;",
    "media-src data: blob:;",
    "font-src data:;",
    "connect-src 'none';",
    "frame-src 'none';",
    "child-src 'none';",
    "worker-src 'none';",
    "object-src 'none';",
    "base-uri 'none';",
    "form-action 'none';",
    asHeader ? "frame-ancestors 'none';" : "",
  ]
    .filter((directive) => directive.length > 0)
    .join(" ");
}

function escapeScript(text: string): string {
  return text.replace(/<\/(script)/gi, "<\\/$1");
}

function escapeJson(value: unknown): string {
  return JSON.stringify(value).replace(/<\/(script)/gi, "<\\/$1");
}

export interface ViewDocumentOptions {
  readonly nonce: string;
  readonly viewKey: string;
  readonly script: string;
  readonly title?: string;
}

/**
 * The view document: one html file with the compiled bundle inlined, a per mount nonce and a
 * strict policy. The document never issues a request of its own.
 */
export function buildViewDocument(options: ViewDocumentOptions): string {
  const policy = escapeScript(viewCsp(options.nonce, false));
  const boot = escapeJson({ protocol: 1, viewKey: options.viewKey, nonce: options.nonce });
  const script = escapeScript(options.script);
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '">',
    "<title>" + (options.title ?? "Goofs view") + "</title>",
    "<style>html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden}#root{width:100%;height:100%}</style>",
    "</head>",
    "<body>",
    '<div id="root"></div>',
    '<script nonce="' + options.nonce + '">window.__GOOF_BOOT__=' + boot + ";</script>",
    '<script nonce="' + options.nonce + '">' + script + "</script>",
    "</body>",
    "</html>",
  ].join("\n");
}

export interface ShellDocumentOptions {
  readonly config: unknown;
  readonly shellScriptUrl: string;
  readonly pixiBackendUrl?: string;
}

/**
 * The trusted shell document. The host injects the boot config as a json data block so the shell
 * needs no inline script and the page policy stays script-src 'self'.
 */
export function buildShellDocument(options: ShellDocumentOptions): string {
  const config = escapeScript(JSON.stringify(options.config ?? null));
  const pixi = options.pixiBackendUrl
    ? '<script type="application/json" id="goofs-pixi-backend">' + escapeScript(JSON.stringify(options.pixiBackendUrl)) + "</script>"
    : "";
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>Goofs overlay</title>",
    '<script type="application/json" id="goofs-overlay-config">' + config + "</script>",
    pixi,
    "<style>",
    "html,body{margin:0;padding:0;background:transparent;overflow:hidden}",
    "#goofs-scene-canvas{position:fixed;inset:0;width:100%;height:100%;pointer-events:none}",
    "#goofs-view-root{position:fixed;inset:0;width:100%;height:100%}",
    "#goofs-view-frame{position:fixed;inset:0;width:100%;height:100%;border:0;background:transparent}",
    "</style>",
    '<script src="' + options.shellScriptUrl + '" defer></script>',
    "</head>",
    "<body>",
    '<canvas id="goofs-scene-canvas"></canvas>',
    '<div id="goofs-view-root"></div>',
    "</body>",
    "</html>",
  ].join("\n");
}

export const SHELL_CONFIG_ELEMENT_ID = "goofs-overlay-config";
export const SHELL_PIXI_ELEMENT_ID = "goofs-pixi-backend";
export const SHELL_SCENE_CANVAS_ID = "goofs-scene-canvas";
export const SHELL_VIEW_ROOT_ID = "goofs-view-root";

export type { ThemeTokens };
