import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

export function chromiumExecutable() {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || (existsSync("/target/audit/pw-browsers") ? "/target/audit/pw-browsers" : null);
  if (!root || !existsSync(root)) return undefined;
  for (const dir of readdirSync(root)) {
    if (!dir.startsWith("chromium")) continue;
    const candidates = [
      join(root, dir, "chrome-linux", "chrome-headless-shell"),
      join(root, dir, "chrome-headless-shell-linux64", "chrome-headless-shell"),
      join(root, dir, "chrome-linux", "chrome"),
      join(root, dir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
      join(root, dir, "chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"),
      join(root, dir, "chrome-win", "chrome.exe"),
      join(root, dir, "chrome-win64", "chrome.exe"),
    ];
    if (process.platform === "win32") {
      candidates.push(join(root, dir, "chrome-headless-shell-win64", "chrome-headless-shell.exe"));
    }
    for (const c of candidates) if (existsSync(c)) return c;
  }
  return undefined;
}
export function prepareBrowserEnv() {
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync("/target/audit/pw-browsers")) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = "/target/audit/pw-browsers";
  }
  const sysroot = "/target/audit/sysroot/usr/lib/x86_64-linux-gnu";
  if (existsSync(sysroot)) process.env.LD_LIBRARY_PATH = [sysroot, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":");
}
export async function launchBrowser() {
  prepareBrowserEnv();
  const executablePath = chromiumExecutable();
  return chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"],
  });
}
