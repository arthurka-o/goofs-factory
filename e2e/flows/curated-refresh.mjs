import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startDesktop, repoRoot } from "../lib/desktop.mjs";
import { assert, tempDir } from "../lib/util.mjs";

export default async function run() {
  const curated = tempDir("goofs-e2e-curated-src-");
  const profile = tempDir("goofs-e2e-curated-");
  mkdirSync(join(curated, "goofs"), { recursive: true });
  const ids = ["chat-chaos-meter", "rps-battle-royale", "tomato-throw"];
  for (const id of ids) {
    cpSync(join(repoRoot, "goofs", id), join(curated, "goofs", id), { recursive: true });
  }
  const env = { GOOFS_CURATED_GOOFS: curated };
  let desktop = await startDesktop({ profile, env });
  try {
    const listed = await desktop.rpc("goofs.list");
    const builtinDigest = {};
    for (const id of ids) {
      const goof = listed.goofs.find((item) => item.id === id);
      assert(goof && goof.origin === "builtin" && goof.readOnly === true, "curated goof " + id + " starts read-only");
      builtinDigest[id] = goof.treeSha256;
      const edited = await desktop.rpc("goofs.edit", { goofId: id });
      assert(edited.origin === "workspace" && edited.lineage?.kind === "curated", "editing " + id + " creates a curated copy");
    }
    const keptPath = join(profile, "workspace", "goofs", "rps-battle-royale", "controls.ts");
    const userEdit = readFileSync(keptPath, "utf8") + "\n// user edit kept\n";
    writeFileSync(keptPath, userEdit);
    await desktop.close({ keepProfile: true });

    for (const id of ids) {
      const sourcePath = join(curated, "goofs", id, "controls.ts");
      writeFileSync(sourcePath, readFileSync(sourcePath, "utf8") + "\n// curated refresh " + id + "\n");
    }
    desktop = await startDesktop({ profile, env });
    const refreshed = await desktop.rpc("goofs.list");
    const chat = refreshed.goofs.find((item) => item.id === "chat-chaos-meter");
    assert(chat.origin === "workspace" && chat.treeSha256 !== builtinDigest["chat-chaos-meter"], "an unmodified curated copy refreshes from the new builtin");
    const refreshedControls = readFileSync(join(profile, "workspace", "goofs", "chat-chaos-meter", "controls.ts"), "utf8");
    assert(refreshedControls.includes("curated refresh chat-chaos-meter"), "the refreshed copy carries the new builtin bytes");
    const keptControls = readFileSync(keptPath, "utf8");
    assert(keptControls === userEdit && !keptControls.includes("curated refresh"), "a user-edited curated copy is not overwritten by a refresh");
    const keptLineage = JSON.parse(readFileSync(join(profile, "workspace", "goofs", "rps-battle-royale", "lineage.json"), "utf8"));
    assert(keptLineage.kind === "curated" && keptLineage.parentId === "rps-battle-royale", "the refreshed lineage names the curated parent");
  } finally {
    await desktop.close();
    rmSync(curated, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true });
  }
}
