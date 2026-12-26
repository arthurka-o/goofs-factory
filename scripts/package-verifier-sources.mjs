import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { notice, sources } from "./package-verifier.mjs";

if (process.argv.length !== 3) throw new Error("Pass the release assets directory");
const out = resolve(process.argv[2]);
const dir = mkdtempSync(join(tmpdir(), "goofs-verifier-sources-"));
try {
  const git = (...args) => execFileSync("git", args, { cwd: dir, timeout: 240_000 });
  git("init", "--quiet", "--bare");
  const files = ["NOTICE.txt"];
  writeFileSync(join(dir, files[0]), notice);
  for (const [name, { repo, commit }] of Object.entries(sources)) {
    const file = `${name}-${commit}.tar.gz`;
    git("fetch", "--quiet", "--depth=1", "--no-tags", repo, commit);
    git("archive", "--format=tar.gz", `--prefix=${name}/`, `--output=${file}`, commit);
    files.push(file);
  }
  mkdirSync(out, { recursive: true });
  execFileSync("tar", ["-cf", join(out, "overlay-checker-sources.tar"), ...files], { cwd: dir });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
