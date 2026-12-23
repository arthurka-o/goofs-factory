import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

export function copyOverlay(overlay) {
  mkdirSync(overlay, { recursive: true });
  for (const asset of ["assets.json", "shell.js", "pixi.backend.js"]) {
    cpSync(join(import.meta.dirname, "../packages/overlay-runtime/dist", asset), join(overlay, asset));
  }
}

export function stageResources(resources, overlay = join(resources, "overlay")) {
  execFileSync(process.execPath, [join(import.meta.dirname, "stage-resources.mjs"), "--out", resources], {
    stdio: "inherit",
  });
  rmSync(join(resources, ".staging.json"));
  copyOverlay(overlay);
}
