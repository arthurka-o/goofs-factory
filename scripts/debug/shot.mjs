import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { freePort, waitFor } from "../../e2e/lib/util.mjs";
import { linkProfileResources, startDesktop } from "../../e2e/lib/desktop.mjs";
import { prepareProfile } from "./desktop.mjs";
import { redactValue } from "./redact.mjs";
import { captureShot, shotBinary, shotScriptEvents } from "../ui-shot.mjs";

const scenariosDir = join(dirname(fileURLToPath(import.meta.url)), "scenarios");

function loadPresets() {
  const file = join(scenariosDir, "shot-presets.json");
  return JSON.parse(readFileSync(file, "utf8")).presets ?? {};
}

async function seedCreation(profile, preset, binary, timeoutMs) {
  const source = resolve(scenariosDir, preset.fixture);
  if (!existsSync(source)) throw new Error("creation fixture not found: " + source);
  const dest = join(profile, "creation-script.json");
  mkdirSync(profile, { recursive: true });
  cpSync(source, dest);
  const desktop = await startDesktop({
    bin: binary,
    profile,
    port: await freePort(),
    env: { GOOFS_TEST_CREATION_SCRIPT: dest },
  });
  try {
    const job = await desktop.rpc("creation.start", {
      description: preset.prompt ?? "Create a goof",
      platforms: preset.platforms ?? ["twitch"],
    });
    await waitFor(async () => {
      const current = await desktop.rpc("creation.get", { jobId: job.id });
      return current.stage === "awaiting_contract" ? current : null;
    }, { timeout: timeoutMs, interval: 100, label: "creation awaiting contract" });
  } finally {
    await desktop.close({ keepProfile: true });
  }
}

export async function runShot(options = {}) {
  const presets = loadPresets();
  const allNames = Object.keys(presets);
  let requested;
  if (options.all || options.preset === "all") requested = allNames;
  else if (!options.preset || options.preset === true) requested = ["dashboard"];
  else requested = String(options.preset).split(",").map((name) => name.trim()).filter(Boolean);
  for (const name of requested) {
    if (!(name in presets)) throw new Error("unknown shot preset: " + name + " (known: " + allNames.join(", ") + ")");
  }
  const mode = options.profile ?? "copy";
  const size = options.size ?? "1280x800";
  const defaultRoot = existsSync("/tmp/opencode") ? "/tmp/opencode/debug-shots" : join("/tmp", "goofs-debug-shots");
  const outDir = resolve(options.out ?? join(defaultRoot, "latest"));
  const timeoutMs = Number(options.timeout ?? 30000);
  const keep = Boolean(options.keep);
  const binary = shotBinary();
  const prepared = prepareProfile(mode, { prefix: "goofs-debug-shot-" });
  const profile = prepared.dir;
  const testMode = mode === "new";
  const report = { ok: true, mode: prepared.mode, profile, size, shots: [] };
  try {
    if (!existsSync(join(profile, "resources"))) linkProfileResources(profile);
    for (const name of requested) {
      const preset = presets[name];
      if (preset.seed === "creation") await seedCreation(profile, preset, binary, timeoutMs);
      const path = captureShot({
        binary,
        profile,
        outDir,
        name,
        query: preset.seed ? null : preset.query ?? null,
        events: shotScriptEvents(preset.seed ? null : preset.query ?? null),
        size,
        testMode: preset.seed ? false : testMode,
        timeout: 120000,
      });
      report.shots.push({
        preset: name,
        path,
        ...(preset.query ? { query: preset.query } : {}),
        ...(preset.seed ? { seeded: preset.seed } : {}),
      });
    }
    if (keep) {
      report.keptProfile = profile;
      console.error("kept profile: " + profile);
    }
    return redactValue(report);
  } finally {
    if (prepared.owned && !keep) rmSync(profile, { recursive: true, force: true });
  }
}
