import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repoRoot } from "../lib/desktop.mjs";
import { assert, assertEqual, tempDir } from "../lib/util.mjs";

export default async function run() {
  if (process.platform !== "linux") return;
  const home = tempDir("goofs-launcher-");
  const launcher = join(home, "scripts/launch-desktop.sh");
  const stub = (path, body) => {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "#!/bin/bash\n" + body, { mode: 0o755 });
  };
  try {
    mkdirSync(dirname(launcher));
    copyFileSync(join(repoRoot, "scripts/launch-desktop.sh"), launcher);
    stub(".local/bin/notify-send", "exit 0");
    stub(".local/bin/cargo", `
      [[ "$CASE" != build ]] || exit 1
      if [[ "$CASE" == launch ]]; then
        [[ "$*" == *goofs-desktop/embedded-preview* && -x target/debug/goofs-preview ]] || exit 1
      fi
      echo "    Finished dev profile in 1.05s"`);
    stub(".local/bin/node", 'echo "resources: up to date at stub"');
    stub("target/debug/goofs-factory", `
      if [[ "$1" == --reopen ]]; then [[ "$CASE" == reopen ]]; exit; fi
      echo "$GOOFS_LAUNCH_START_MS-$$" > "$HOME/run-id"`);
    stub(".config/goofs-factory/restart-server.sh", 'echo server >> "$HOME/events"; exit 1');
    stub(".local/bin/podman", `
      echo "$1" >> "$HOME/events"
      case "$1" in
        container) [[ "$CASE" != external ]] ;;
        inspect) if [[ "$CASE" == warm ]]; then echo running; else echo exited; fi ;;
        start) [[ "$CASE" != broken && "$2" == goofs-postgres ]] ;;
        exec) [[ "$2 $3" == "goofs-postgres pg_isready" ]] || exit 125
              if [[ "$CASE" == cold && ! -f "$HOME/tried" ]]; then touch "$HOME/tried"; exit 2; fi ;;
        *) exit 125 ;;
      esac`);
    const timings = join(home, ".local/state/goofs-factory-iterations.jsonl");
    let runs = 0;
    function check(name, expected, status = "server_failed") {
      writeFileSync(join(home, "events"), "");
      const result = spawnSync("bash", [launcher], {
        env: { HOME: home, PATH: "/usr/bin:/bin", CASE: name }, timeout: 5000,
      });
      assertEqual(result.status, ["reopen", "launch"].includes(name) ? 0 : 1, name + " exit status");
      assertEqual(readFileSync(join(home, "events"), "utf8").trim(), expected.join("\n"), name + " startup order");
      const records = readFileSync(timings, "utf8").trim().split("\n").map(line => JSON.parse(line));
      assertEqual(records.length, ++runs, "one launcher entry per attempt");
      const row = records.at(-1);
      assertEqual(row.status, status, name + " stage");
      assert(row.elapsedMs >= 0 && row.startedAtMs > 0, "timestamped duration");
      assertEqual(row.buildMs === null, name === "reopen", "only measure actual builds");
      assertEqual(row.cargoReportedMs, ["build","reopen"].includes(name) ? null : 1050, "Cargo duration");
      if (name === "launch") {
        assertEqual(row.runId, readFileSync(join(home, "run-id"), "utf8").trim(), "desktop correlation");
        assertEqual(row.resources, "cached", "resource cache hit");
        assertEqual(row.serverReadyMs, null, "no local server");
      }
    }
    check("cold", ["container", "inspect", "start", "exec", "exec", "server"]);
    check("warm", ["container", "inspect", "exec", "server"]);
    check("broken", ["container", "inspect", "start"], "database_failed");
    check("external", ["container", "server"]);
    check("reopen", [], "reopened");
    check("build", [], "build_failed");
    chmodSync(join(home, ".config/goofs-factory/restart-server.sh"), 0o600);
    stub(".local/lib/goofs-factory-dev/goofs-preview", "exit 0");
    check("launch", [], "desktop_exec");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
