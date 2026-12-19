#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readWavFile } from "./debug/audio.mjs";
import { defaultProfileDir, openDesktop, profileSecrets, serviceStatusReport } from "./debug/desktop.mjs";
import { validateSource } from "./debug/goof.mjs";
import { runLiveSmoke } from "./debug/live.mjs";
import { runOverlay } from "./debug/overlay.mjs";
import { redactValue } from "./debug/redact.mjs";
import { runScenario } from "./debug/ui.mjs";

const usage = `Usage: pnpm debug <command> [options]

Commands:
  status [--profile DIR]
  rpc <method> [--params JSON] [--profile new|copy|DIR] [--keep]
  ui --script <scenario> [--profile new|copy|DIR] [--keep] [--timeout MS]
  validate --source DIR [--keep]
  overlay --instance ID [--live | --goof ID [--source DIR]] [--profile new|copy|DIR] [--eval EXPR] [--screenshot PATH] [--audio] [--keep]
  audio --file PATH [--expect-silent | --expect-non-silent]
  live-smoke [--scenario NAME] [--instance ID] [--profile DIR] [--send-chat TEXT] [--wav PATH] [--timeout MS]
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
  });
  console.log(JSON.stringify(report, null, 2));
  return 0;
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
  const { positionals, options } = parseArgs(rest);
  try {
    if (command === "status") return await statusCommand(options);
    if (command === "rpc") return await rpcCommand(positionals, options);
    if (command === "ui") return await uiCommand(options);
    if (command === "validate") return await validateCommand(options);
    if (command === "overlay") return await overlayCommand(options);
    if (command === "audio") return audioCommand(positionals, options);
    if (command === "live-smoke") return await liveSmokeCommand(options);
    throw new Error("unknown command: " + command);
  } catch (error) {
    printError(error);
    return 1;
  }
}

process.exitCode = await main();
