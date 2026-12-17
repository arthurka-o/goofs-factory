#!/usr/bin/env node
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const dist = join(root, "dist");
const port = Number(process.env.PORT ?? 4319);

const config = {
  instanceId: "preview",
  nonce: "0123456789abcdef0123456789abcdef",
  viewScriptUrl: "/view.js",
  initialState: { score: 0, round: 1, players: [] },
  controls: { paused: false },
  theme: {
    color: { bg: "#161616", text: "#fafafa", accent: "#3b5cf6" },
    font: { family: "InterVariable, system-ui, sans-serif" },
  },
  audioEnabled: false,
  sceneSpec: {
    version: 1,
    kind: "visual-recipe",
    capacity: 4096,
    seed: 7,
    bounds: { width: 1920, height: 1080 },
    sprite: { shape: "rect", width: 12, height: 12 },
    recipe: {
      preset: "confetti",
      emitRate: 40,
      lifeMs: [1200, 2800],
      speed: [80, 220],
      gravity: [120, 60],
      size: [6, 14],
      alpha: [0.7, 1],
      colorPalette: ["#f2cf76", "#f17471", "#6bd586", "#7698fd"],
    },
  },
};

function html(backend) {
  const boot = backend ? { ...config, backend } : config;
  const json = JSON.stringify(boot).replace(/<\/(script)/gi, "<\\/$1");
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>Goofs overlay dev</title>",
    '<script type="application/json" id="goofs-overlay-config">' + json + "</scr" + "ipt>",
    "<style>",
    "html,body{margin:0;padding:0;background:#161616;overflow:hidden}",
    "#goofs-scene-canvas{position:fixed;inset:0;width:100%;height:100%;pointer-events:none}",
    "#goofs-view-root{position:fixed;inset:0;width:100%;height:100%}",
    "</style>",
    '<script src="/dist/shell.js" defer></script>',
    '<script src="/dev-host.js" defer></script>',
    "</head>",
    "<body>",
    '<canvas id="goofs-scene-canvas"></canvas>',
    '<div id="goofs-view-root"></div>',
    "</body>",
    "</html>",
  ].join("\n");
}

const server = createServer((request, response) => {
  const rawUrl = request.url ?? "/";
  const url = rawUrl.split("?")[0];
  const backend = new URL("http://127.0.0.1/" + rawUrl).searchParams.get("backend") ?? undefined;
  const send = (status, type, body) => {
    response.writeHead(status, {
      "content-type": type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(body);
  };
  if (url === "/" || url === "/index.html") {
    send(200, "text/html; charset=utf-8", html(backend));
    return;
  }
  if (url === "/view.js") {
    readFile(join(root, "src/dev-view.js"), "utf8")
      .then((body) => send(200, "application/javascript; charset=utf-8", body))
      .catch(() => send(404, "text/plain", "missing"));
    return;
  }
  if (url === "/dev-host.js") {
    readFile(join(root, "src/dev-host.js"), "utf8")
      .then((body) => send(200, "application/javascript; charset=utf-8", body))
      .catch(() => send(404, "text/plain", "missing"));
    return;
  }
  if (url === "/dist/shell.js" || url === "/dist/pixi.backend.js") {
    readFile(join(dist, url.slice("/dist/".length)), "utf8")
      .then((body) => send(200, "application/javascript; charset=utf-8", body))
      .catch(() => send(404, "text/plain", "run the build first"));
    return;
  }
  send(404, "text/plain", "not found");
});

server.listen(port, "127.0.0.1", () => {
  console.log("overlay dev preview: http://127.0.0.1:" + port + "/");
});
