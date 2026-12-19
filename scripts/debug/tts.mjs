import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseWav } from "./audio.mjs";
import { openDesktop, profileSecrets } from "./desktop.mjs";
import { redactValue } from "./redact.mjs";
import { scenarioPath } from "./ui.mjs";

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function loadScenario(options) {
  if (!options.scenario || options.scenario === true) return null;
  return JSON.parse(readFileSync(scenarioPath(options.scenario), "utf8"));
}

function compactSamples(samples) {
  if (samples.length <= 50) return samples;
  return [...samples.slice(0, 25), ...samples.slice(-25)];
}

export async function runTts(options = {}) {
  const scenario = loadScenario(options);
  const model = options.model ?? scenario?.model ?? "piper-lessac-medium";
  const download = Boolean(options.download) || Boolean(scenario?.download);
  const speakText = typeof options.speak === "string" ? options.speak : scenario?.speak;
  const expectSilent = Boolean(options["expect-silent"]) || scenario?.expect?.audio?.silent === true;
  const expectNonSilent = Boolean(options["expect-non-silent"]) || scenario?.expect?.audio?.nonSilent === true;
  const timeoutMs = Number(options.timeout ?? scenario?.timeoutMs ?? 300000);
  const keep = Boolean(options.keep);
  const session = await openDesktop({
    profile: options.profile ?? "new",
    keep,
    prefix: "goofs-debug-tts-",
  });
  const secrets = [];
  try {
    secrets.push(...profileSecrets(session.profile));
    const desktop = session.desktop;
    let catalog = await desktop.rpc("tts.catalog", {});
    let row = (catalog.models ?? []).find((item) => item.id === model);
    if (!row) throw new Error("unknown TTS model: " + model);
    const report = {
      ok: true,
      model,
      installed: Boolean(row.installed),
      active: Boolean(row.active),
      inApp: Boolean(row.inApp),
      engineReady: Boolean(catalog.engineReady),
      mode: catalog.mode ?? null,
      download: null,
      spoken: null,
    };
    if (download) {
      if (!row.inApp) throw new Error(model + " is downloaded from its project page, not in app");
      if (row.installed) {
        report.download = { performed: false, skipped: true, reason: "already installed" };
      } else {
        const startedAt = Date.now();
        const started = await desktop.rpc("tts.download", { modelId: model });
        const samples = [];
        let lastKey = "";
        let inactiveSince = null;
        for (;;) {
          const progress = await desktop.rpc("tts.downloadProgress", { modelId: model });
          catalog = await desktop.rpc("tts.catalog", {});
          row = (catalog.models ?? []).find((item) => item.id === model);
          if (progress.active) {
            inactiveSince = null;
            const entry = {
              atMs: Date.now() - startedAt,
              phase: progress.phase,
              percent: Math.round(progress.percent ?? 0),
              downloadedBytes: progress.downloadedBytes ?? 0,
              totalBytes: progress.totalBytes ?? 0,
            };
            const key = entry.phase + ":" + entry.percent;
            if (key !== lastKey) {
              samples.push(entry);
              lastKey = key;
            }
          } else if (!row?.installed) {
            if (inactiveSince === null) inactiveSince = Date.now();
            else if (Date.now() - inactiveSince > 1500) throw new Error("TTS download stopped before the model was installed");
          }
          if (row?.installed) break;
          if (Date.now() - startedAt > timeoutMs) throw new Error("TTS download timed out after " + timeoutMs + "ms");
          await sleep(100);
        }
        const installed = await desktop.rpc("tts.use", { modelId: model });
        catalog = await desktop.rpc("tts.catalog", {});
        row = (catalog.models ?? []).find((item) => item.id === model);
        report.download = {
          performed: true,
          skipped: false,
          started: Boolean(started.started),
          durationMs: Date.now() - startedAt,
          phases: Array.from(new Set(samples.map((sample) => sample.phase))),
          sampleCount: samples.length,
          progressSamples: compactSamples(samples),
          activeModel: installed.activeModel ?? null,
        };
        report.installed = Boolean(row?.installed);
        report.active = Boolean(row?.active);
        report.mode = installed.mode ?? catalog.mode ?? null;
        report.engineReady = Boolean(catalog.engineReady);
      }
    }
    if (expectNonSilent && !speakText) throw new Error("--expect-non-silent needs --speak TEXT");
    if (speakText) {
      if (!row?.installed) throw new Error(model + " is not installed; pass --download or install it first");
      await desktop.rpc("tts.use", { modelId: model });
      catalog = await desktop.rpc("tts.catalog", {});
      row = (catalog.models ?? []).find((item) => item.id === model);
      const spoken = await desktop.rpc("integrations.tts.speak", { text: speakText });
      const bytes = Buffer.from(String(spoken.audioBase64 ?? ""), "base64");
      const stats = parseWav(bytes);
      if (options.wav) {
        const wavPath = resolve(options.wav);
        mkdirSync(dirname(wavPath), { recursive: true });
        writeFileSync(wavPath, bytes);
      }
      report.spoken = {
        mode: spoken.mode ?? null,
        model: spoken.model ?? null,
        mime: spoken.mime ?? null,
        audioBytes: spoken.audioBytes ?? bytes.length,
        stats,
        ...(options.wav ? { wav: resolve(options.wav) } : {}),
      };
      report.installed = Boolean(row?.installed);
      report.active = Boolean(row?.active);
      report.mode = catalog.mode ?? spoken.mode ?? report.mode;
      report.engineReady = Boolean(catalog.engineReady);
      if (!stats.valid) throw new Error("the spoken audio is not a readable WAV: " + stats.reason);
      if (expectSilent && !stats.silent) throw new Error("the spoken audio is not silent");
      if (expectNonSilent && stats.silent) throw new Error("the spoken audio is silent");
    }
    if (keep) {
      report.keptProfile = session.profile;
      console.error("kept profile: " + session.profile);
    }
    return { report: redactValue(report, secrets), ok: true };
  } catch (error) {
    const wrapped = new Error(error.message ?? String(error));
    wrapped.code = error.code ?? error.error?.tag;
    wrapped.path = error.error?.path ?? error.path;
    wrapped.retryable = error.error?.retryable ?? error.retryable;
    wrapped.secrets = secrets;
    throw wrapped;
  } finally {
    await session.close();
  }
}
