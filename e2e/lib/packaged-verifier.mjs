import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, assertEqual } from "./util.mjs";

export function checkPackagedVerifier(runtime) {
  const windows = process.platform === "win32";
  for (const file of ["NOTICE.txt", "LICENSE", "LICENSES.chromium.html", "resources/app/verifier.cjs",
    "locales/en-US.pak", windows ? "ffmpeg.dll" : "libffmpeg.so"]) {
    assert(existsSync(join(runtime, file)), `missing checker file ${file}`);
  }
  const cwd = mkdtempSync(join(tmpdir(), "Goofs checker "));
  try {
    writeFileSync(join(cwd, "preview.html"), `<!doctype html><canvas width="8" height="8"></canvas>
      <pre id="preview-report" hidden></pre><script>
      const canvas = document.querySelector("canvas");
      canvas.getContext("2d").fillRect(0, 0, 8, 8);
      const blocked = fetch("goofs-check://preview/unexpected").then(() => false, () => true);
      const popup = window.open("about:blank");
      setTimeout(async () => {
        document.querySelector("pre").textContent = JSON.stringify([
          typeof process, typeof require, innerWidth, innerHeight, location.origin, await blocked, popup === null,
        ]);
      }, 900);
      </script>`);
    const args = ["--window-size=1280,720", "--force-device-scale-factor=1", "--lang=en-US", "--user-data-dir=profile"];
    if (!windows) args.push("--ozone-platform=headless", "--ozone-override-screen-size=1920,1080");
    const env = windows
      ? { SystemRoot: process.env.SystemRoot, USERPROFILE: cwd, LOCALAPPDATA: cwd, APPDATA: cwd, TEMP: cwd, TMP: cwd }
      : { PATH: "/usr/bin:/bin", HOME: cwd, TMPDIR: cwd };
    let exe = join(runtime, windows ? "electron.exe" : "electron");
    if (!windows && existsSync("/usr/bin/bwrap")) {
      // Ubuntu can grant user namespaces to Bubblewrap while denying them to a standalone Electron.
      args.unshift("--die-with-parent", "--unshare-all", "--ro-bind", "/", "/", "--dev", "/dev",
        "--proc", "/proc", "--bind", cwd, cwd, "--chdir", cwd, "--", exe);
      exe = "/usr/bin/bwrap";
    }
    execFileSync(exe, args,
      { cwd, env, timeout: 60_000, killSignal: "SIGKILL", windowsHide: true, stdio: "pipe" });
    assertEqual(JSON.parse(readFileSync(join(cwd, "report.json"))), ["undefined", "undefined", 1280, 720, "null", true, true],
      "timer fired in an isolated renderer");
    const png = readFileSync(join(cwd, "preview.png"));
    assert(png.toString("ascii", 1, 4) === "PNG" && png.readUInt32BE(16) === 1280 &&
      png.readUInt32BE(20) === 720 && png[25] === 6, "checker returned a 1280x720 RGBA frame");
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}
