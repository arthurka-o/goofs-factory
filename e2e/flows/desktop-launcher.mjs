import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repoRoot } from "../lib/desktop.mjs";
import { assertEqual, tempDir } from "../lib/util.mjs";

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
    for (const cmd of ["cargo", "node", "notify-send"]) stub(".local/bin/" + cmd, "exit 0");
    stub("target/debug/goofs-factory", '[[ "$1" == --reopen && "$CASE" == reopen ]]');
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
    function check(name, expected) {
      writeFileSync(join(home, "events"), "");
      const result = spawnSync("bash", [launcher], {
        env: { HOME: home, PATH: "/usr/bin:/bin", CASE: name }, timeout: 5000,
      });
      assertEqual(result.status, name === "reopen" ? 0 : 1, name + " stops at the fake server boundary");
      assertEqual(readFileSync(join(home, "events"), "utf8").trim(), expected.join("\n"), name + " startup order");
    }
    check("cold", ["container", "inspect", "start", "exec", "exec", "server"]);
    check("warm", ["container", "inspect", "exec", "server"]);
    check("broken", ["container", "inspect", "start"]);
    check("external", ["container", "server"]);
    check("reopen", []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
