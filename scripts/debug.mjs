#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readWavFile } from "./debug/audio.mjs";
import { runCreate } from "./debug/create.mjs";
import { runCreation } from "./debug/creation.mjs";
import { runDiagnostics } from "./debug/diagnostics.mjs";
import { defaultProfileDir, openDesktop, profileSecrets, serviceStatusReport } from "./debug/desktop.mjs";
import { validateSource } from "./debug/goof.mjs";
import { runLiveSmoke } from "./debug/live.mjs";
import { runOverlay } from "./debug/overlay.mjs";
import { runPackagedSmoke } from "./debug/packaged.mjs";
import { redactValue } from "./debug/redact.mjs";
import { runShot } from "./debug/shot.mjs";
import { runTts } from "./debug/tts.mjs";
import { runScenario } from "./debug/ui.mjs";

const usage = `Usage: pnpm debug <command> [options]

Commands:
  bench run SUITE.json --out DIR [--source DIR]
  bench resume DIR [--source DIR]
  bench replay DIR --out NEW_DIR [--source DIR]
  bench report DIR [--against BASELINE_DIR] [--rescore SUITE.json]
  qa run --case phrase-revision
  qa inspect --job ID [--profile DIR]
  qa run --job ID --mode reconstructed [--profile DIR]
  status [--profile DIR]
  rpc <method> [--params JSON] [--profile new|copy|DIR] [--keep]
  ui --script <scenario> [--profile new|copy|DIR] [--keep] [--timeout MS] [--allow-network]
  shot --preset NAME[,NAME] [--profile new|copy|DIR] [--out DIR] [--size WxH] [--keep]
  validate --source DIR [--keep]
  create --prompt TEXT [--fixture FILE | --real-model --base-url URL | --managed --profile copy] [--profile new|copy|DIR] [--keep] [--timeout MS]
    --real-model uses direct MiniMax DeepSeek-Flash only (--vendor minimax --model DeepSeek-Flash --base-url https://api.minimax.io/v1)
    --managed uses the loopback server gateway from an isolated copied profile
  creation list [--profile DIR] [--limit N]
  creation show [JOB_ID|latest] [--profile DIR] [--trace]
  creation benchmark [JOB_ID|latest] [--baseline JOB_ID] [--profile DIR]
  creation suite CASES.json (--preview | --profile DIR)
  creation replay [JOB_ID|latest] [--profile DIR] [--keep]
  diagnostics [JOB_ID|latest] [--profile DIR] [--server-dir DIR]
    merged desktop and server diagnostics trace for a creation job
  Prices for benchmark, suite and diagnostics: --input-usd-per-million N --output-usd-per-million N [--cached-input-usd-per-million N]
  tts [--scenario NAME] [--model ID] [--download] [--speak TEXT] [--expect-non-silent] [--wav PATH] [--profile new|copy|DIR] [--keep]
  overlay --instance ID [--live | --goof ID [--source DIR]] [--profile new|copy|DIR] [--eval EXPR] [--screenshot PATH] [--audio] [--keep]
  audio --file PATH [--expect-silent | --expect-non-silent] [--expect-clipped] [--expect-channels N] [--expect-rate N] [--expect-format pcm|float]
  live-smoke [--scenario NAME] [--instance ID] [--profile DIR] [--send-chat TEXT] [--wav PATH] [--timeout MS]
  packaged-smoke (--bin PATH | --app PATH) [--timeout MS]
`;

function parseArgs(argv) {
  const positionals = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    if (equals !== -1) {
      options[arg.slice(2, equals)] = arg.slice(equals + 1);
      continue;
    }
    const name = arg.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      options[name] = true;
    } else {
      options[name] = next;
      index += 1;
    }
  }
  return { positionals, options };
}

function printError(error) {
  const payload = { ok: false, error: { tag: error.code ?? error.tag ?? "debug_error", message: error.message ?? String(error) } };
  if (error.path !== undefined) payload.error.path = error.path;
  if (error.retryable !== undefined) payload.error.retryable = error.retryable;
  if (error.actionIndex !== undefined) {
    payload.actionIndex = error.actionIndex;
    payload.action = error.action;
  }
  if (error.state !== undefined) payload.state = error.state;
  console.error(JSON.stringify(redactValue(payload, error.secrets ?? []), null, 2));
  process.exitCode = 1;
}

async function statusCommand(options) {
  const dir = options.profile ? resolve(options.profile) : defaultProfileDir();
  const report = await serviceStatusReport(dir);
  console.log(JSON.stringify(report, null, 2));
  return 0;
}

async function rpcCommand(positionals, options) {
  const method = positionals[0];
  let params = {};
  if (options.params !== undefined) {
    try {
      params = JSON.parse(options.params);
    } catch (error) {
      throw new Error("--params is not valid JSON: " + error.message);
    }
  }
  const session = await openDesktop({ profile: options.profile ?? "new", keep: Boolean(options.keep), prefix: "goofs-debug-rpc-" });
  try {
    const secrets = profileSecrets(session.profile);
    if (method) {
      try {
        const result = await session.desktop.rpc(method, params);
        console.log(JSON.stringify(redactValue(result ?? null, secrets), null, 2));
        return 0;
      } catch (error) {
        const wrapped = new Error(error.message ?? String(error));
        wrapped.code = error.code ?? error.error?.tag ?? "rpc_error";
        wrapped.path = error.error?.path ?? error.path;
        wrapped.retryable = error.error?.retryable ?? error.retryable;
        wrapped.secrets = secrets;
        throw wrapped;
      }
    }
    if (process.stdin.isTTY) throw new Error("a method argument or JSON lines on stdin is required");
    const lines = readFileSync(0, "utf8").split("\n").map((line) => line.trim()).filter(Boolean);
    if (!lines.length) throw new Error("a method argument or JSON lines on stdin is required");
    let failed = false;
    for (const line of lines) {
      let request;
      try {
        request = JSON.parse(line);
      } catch {
        request = { method: line, params: {} };
      }
      const requestMethod = typeof request === "string" ? request : request?.method;
      const requestParams = request && typeof request === "object" ? request.params ?? {} : {};
      if (!requestMethod) {
        console.log(JSON.stringify({ ok: false, error: { tag: "invalid_request", message: "stdin line has no method" } }));
        failed = true;
        continue;
      }
      try {
        const value = await session.desktop.rpc(requestMethod, requestParams);
        console.log(JSON.stringify(redactValue({ method: requestMethod, ok: true, value: value ?? null }, secrets)));
      } catch (error) {
        const errorPath = error.error?.path ?? error.path;
        const retryable = error.error?.retryable ?? error.retryable;
        const errorValue = {
          tag: error.code ?? error.error?.tag ?? "rpc_error",
          message: error.message ?? String(error),
          ...(errorPath ? { path: errorPath } : {}),
          ...(retryable !== undefined ? { retryable } : {}),
        };
        console.log(JSON.stringify(redactValue({ method: requestMethod, ok: false, error: errorValue }, secrets)));
        failed = true;
      }
    }
    return failed ? 1 : 0;
  } finally {
    await session.close();
  }
}

async function uiCommand(options) {
  if (!options.script || options.script === true) throw new Error("--script <file> is required");
  const report = await runScenario(options.script, {
    profile: options.profile,
    keep: Boolean(options.keep),
    timeoutMs: options.timeout !== undefined ? Number(options.timeout) : undefined,
    allowNetwork: Boolean(options["allow-network"]),
  });
  console.log(JSON.stringify(report, null, 2));
  return 0;
}

async function shotCommand(options) {
  const report = await runShot(options);
  console.log(JSON.stringify(report, null, 2));
  return 0;
}

async function createCommand(options) {
  const { report, ok } = await runCreate(options);
  console.log(JSON.stringify(report, null, 2));
  return ok ? 0 : 1;
}

async function creationCommand(positionals, options) {
  const { report, ok } = await runCreation(positionals, options);
  console.log(JSON.stringify(report, null, 2));
  return ok ? 0 : 1;
}

function diagnosticsCommand(positionals, options) {
  const { report, ok } = runDiagnostics(positionals, options);
  console.log(JSON.stringify(report, null, 2));
  return ok ? 0 : 1;
}

async function ttsCommand(options) {
  const { report, ok } = await runTts(options);
  console.log(JSON.stringify(report, null, 2));
  return ok ? 0 : 1;
}

async function packagedCommand(options) {
  const { report, ok } = await runPackagedSmoke(options);
  console.log(JSON.stringify(report, null, 2));
  return ok ? 0 : 1;
}

async function validateCommand(options) {
  if (!options.source || options.source === true) throw new Error("--source DIR is required");
  const { summary, ok } = await validateSource(options.source, { keep: Boolean(options.keep) });
  console.log(JSON.stringify(summary, null, 2));
  if (!ok) console.error("validation failed for " + summary.goofId);
  return ok ? 0 : 1;
}

async function overlayCommand(options) {
  const { report, ok } = await runOverlay(options);
  console.log(JSON.stringify(report, null, 2));
  return ok ? 0 : 1;
}

function audioCommand(positionals, options) {
  const file = options.file ?? positionals[0];
  if (!file || file === true) throw new Error("--file PATH is required");
  const path = resolve(file);
  const stats = readWavFile(path);
  console.log(JSON.stringify({ file: path, ...stats }, null, 2));
  if (!stats.valid) return 1;
  if (options["expect-silent"] && !stats.silent) {
    console.error("audio is not silent");
    return 1;
  }
  if (options["expect-non-silent"] && stats.silent) {
    console.error("audio is silent");
    return 1;
  }
  if (options["expect-clipped"] && !stats.clipped) {
    console.error("audio is not clipped");
    return 1;
  }
  if (options["expect-channels"] !== undefined && stats.channels !== Number(options["expect-channels"])) {
    console.error("audio has " + stats.channels + " channels, expected " + options["expect-channels"]);
    return 1;
  }
  if (options["expect-rate"] !== undefined && stats.sampleRate !== Number(options["expect-rate"])) {
    console.error("audio sample rate is " + stats.sampleRate + ", expected " + options["expect-rate"]);
    return 1;
  }
  if (options["expect-format"] !== undefined && stats.format !== options["expect-format"]) {
    console.error("audio format is " + stats.format + ", expected " + options["expect-format"]);
    return 1;
  }
  return 0;
}

async function liveSmokeCommand(options) {
  const { report, ok } = await runLiveSmoke(options);
  console.log(JSON.stringify(report, null, 2));
  return ok ? 0 : 1;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h" || command === "help") {
    console.log(usage);
    return command ? 0 : 1;
  }
  try {
    if (command === "bench") {
      const { runBench } = await import("./debug/bench/run.mjs");
      const { report, exitCode } = await runBench(rest);
      console.log(JSON.stringify(redactValue(report), null, 2));
      return exitCode;
    }
    if (command === "qa") {
      const { runQa } = await import("./debug/qa/run.mjs");
      const { report, exitCode } = await runQa(rest);
      console.log(JSON.stringify(report, null, 2));
      return exitCode;
    }
    const { positionals, options } = parseArgs(rest);
    if (command === "status") return await statusCommand(options);
    if (command === "rpc") return await rpcCommand(positionals, options);
    if (command === "ui") return await uiCommand(options);
    if (command === "shot") return await shotCommand(options);
    if (command === "validate") return await validateCommand(options);
    if (command === "create") return await createCommand(options);
    if (command === "creation") return await creationCommand(positionals, options);
    if (command === "diagnostics") return diagnosticsCommand(positionals, options);
    if (command === "tts") return await ttsCommand(options);
    if (command === "overlay") return await overlayCommand(options);
    if (command === "audio") return audioCommand(positionals, options);
    if (command === "live-smoke") return await liveSmokeCommand(options);
    if (command === "packaged-smoke") return await packagedCommand(options);
    throw new Error("unknown command: " + command);
  } catch (error) {
    printError(error);
    return command === "bench" ? error.exitCode ?? 1 : 1;
  }
}

process.exitCode = await main();
