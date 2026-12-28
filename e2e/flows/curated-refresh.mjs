import { existsSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startDesktop, repoRoot } from "../lib/desktop.mjs";
import { assert, expectRpcError, tempDir, waitFor } from "../lib/util.mjs";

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
      if (id === "tomato-throw") continue;
      const edited = await desktop.rpc("goofs.edit", { goofId: id });
      assert(edited.origin === "workspace" && edited.lineage?.kind === "curated", "editing " + id + " creates a curated copy");
    }
    const saved = {instanceId:"saved-tomatoes"};
    await desktop.rpc("instances.create",{...saved,goofId:"tomato-throw", name:"Saved tomatoes"});
    await desktop.rpc("instances.start",saved);
    await desktop.rpc("instances.event",{...saved,event:{type:"chat",user:"Ana",text:"!tomato"}});
    await waitFor(async () => (await desktop.rpc("instances.get",saved)).state.hits === 1, {label:"original progress"});
    await desktop.rpc("instances.stop",saved);
    const sibling = { instanceId: "other-tomatoes" };
    await desktop.rpc("instances.create", { ...sibling, goofId: "tomato-throw", name: "Other tomatoes" });
    await desktop.rpc("instances.start", sibling);
    await desktop.rpc("instances.stop", sibling);
    const keptPath = join(profile, "workspace", "goofs", "rps-battle-royale", "controls.ts");
    const userEdit = readFileSync(keptPath, "utf8") + "\n// user edit kept\n";
    writeFileSync(keptPath, userEdit);
    await desktop.close({ keepProfile: true });

    for (const id of ids) {
      const sourcePath = join(curated, "goofs", id, "controls.ts");
      writeFileSync(sourcePath, readFileSync(sourcePath, "utf8") + "\n// curated refresh " + id + "\n");
    }
    desktop = await startDesktop({ profile, env });
    const installed = (await desktop.rpc("goofs.list")).goofs.find(g => g.id === "tomato-throw");
    assert(installed.origin === "workspace" && installed.treeSha256 === builtinDigest["tomato-throw"],
      "the first saved run pins its bundled source across application updates");
    const path = join(profile, "workspace", "goofs", "tomato-throw");
    const src = join(path, "goof.json");
    const original = readFileSync(src, "utf8");
    const checked = JSON.parse(readFileSync(join(path, "manifest.json"), "utf8"));
    assert(checked.goofApi === 1 && checked.fingerprints.treeSha256 === installed.treeSha256,
      "the original API and manifest still match the installed source");
    await desktop.rpc("instances.start", saved);
    assert((await desktop.rpc("instances.get", saved)).state.hits === 1, "Resume keeps progress on the pinned version");
    await desktop.rpc("instances.stop", saved);
    writeFileSync(src, JSON.stringify({ ...JSON.parse(original), goofApi: 999 }));
    await expectRpcError(desktop.rpc("goofs.validate", { goofId: "tomato-throw" }), "unsupported_goof_api");
    assert((await desktop.rpc("goofs.readiness", saved)).status === "blocked", "a future API blocks rather than regenerates");
    writeFileSync(src, original + "\n");
    await expectRpcError(desktop.rpc("goofs.rename", { goofId: "tomato-throw", name: "Changed" }), "tree_changed");
    writeFileSync(src, original);
    await desktop.close({ keepProfile: true });

    desktop = await startDesktop({ profile, env: { ...env, GOOFS_REFRESH_CURATED: "1" } });
    const refreshed = await desktop.rpc("goofs.list");
    const chat = refreshed.goofs.find((item) => item.id === "chat-chaos-meter");
    assert(chat.origin === "workspace" && chat.treeSha256 !== builtinDigest["chat-chaos-meter"], "an unmodified curated copy refreshes from the new builtin");
    const refreshedControls = readFileSync(join(profile, "workspace", "goofs", "chat-chaos-meter", "controls.ts"), "utf8");
    assert(refreshedControls.includes("curated refresh chat-chaos-meter"), "the refreshed copy carries the new builtin bytes");
    const keptControls = readFileSync(keptPath, "utf8");
    assert(keptControls === userEdit && !keptControls.includes("curated refresh"), "a user-edited curated copy is not overwritten by a refresh");
    const keptLineage = JSON.parse(readFileSync(join(profile, "workspace", "goofs", "rps-battle-royale", "lineage.json"), "utf8"));
    assert(keptLineage.kind === "curated" && keptLineage.parentId === "rps-battle-royale", "the refreshed lineage names the curated parent");
    const dir = join(profile,"workspace","goofs","tomato-throw");
    const generated = join(dir,"manifest.json");
    assert(!existsSync(generated), "refresh discards the previous manifest");
    const logic = join(dir, "logic.ts");
    const source = readFileSync(logic, "utf8");
    writeFileSync(logic, source + "\n// local edit\n");
    const edited = await desktop.rpc("goofs.readiness", saved);
    assert(edited.status === "blocked" && edited.reasons.some(r => r.startsWith("unvalidated:")),
      "an unvalidated local edit stays blocked");
    writeFileSync(logic, source);
    await desktop.rpc("ui.start");
    const button = (s,name) => s.elements.find(e => e.role === "button" && !e.disabled && e.name === name);
    const screen = (label, check) => waitFor(async () => {
      const s = await desktop.rpc("ui.snapshot",{waitMs:120});
      return check(s) ? s : null;
    }, {label,timeout:15000});
    const click = async name => {
      const s = await screen(name,s => button(s,name));
      await desktop.rpc("ui.click",{target:"path:"+button(s,name).path});
    };
    await click("Search goofs and commands");
    await screen("search saved instances", s => s.palette);
    await desktop.rpc("ui.setInput", { key: "palette", value: "Saved tomatoes" });
    await click("Open Saved tomatoes");
    const resume = async () => {
      const ready = await screen("resume the selected saved run", s =>
        s.focus.instanceId === saved.instanceId && s.texts.includes("Resume Saved tomatoes?") &&
        button(s, "Start fresh") && s.elements.some(e => e.key === "start-goof" && !e.disabled));
      if (ready.toasts.length) await desktop.rpc("ui.key", { key: "Escape" });
      await click("Resume with manual controls");
    };
    const running = s => s.focus.instanceId === saved.instanceId && button(s, "Stop live goof") &&
      s.instances.some(i => i.id === saved.instanceId && i.status === "running");
    await resume();
    await screen("Resume explains how to recover", s => s.toasts.some(t => t.detail.includes("Start fresh")));
    assert(!existsSync(generated) && (await desktop.rpc("instances.get", saved)).state.hits === 1,
      "Resume leaves the saved run and missing manifest untouched");
    await desktop.rpc("ui.key", { key: "Escape" });
    const fresh = async action => {
      await click("Start fresh");
      const prompt = await screen("confirm fresh start for the selected run", s =>
        s.confirm?.label === "Start fresh" && s.confirm.body.includes("Saved tomatoes"));
      const dialog = prompt.elements.find(e => e.role === "alertdialog");
      assert(dialog, "recovery requires explicit confirmation");
      const choice = prompt.elements.find(e => e.role === "button" && !e.disabled && e.name === action &&
        e.path.startsWith(dialog.path + "/"));
      assert(choice, `recovery prompt offers ${action}`);
      await desktop.rpc("ui.click", { target: "path:" + choice.path });
      await screen("recovery prompt closed", s => !s.confirm);
    };
    await fresh("Cancel");
    assert(!existsSync(generated) && (await desktop.rpc("instances.get", saved)).state.hits === 1,
      "cancelling recovery leaves both the missing manifest and saved progress untouched");
    await fresh("Start fresh");
    await screen("revalidate refreshed example", running);
    const other = await desktop.rpc("goofs.readiness", sibling);
    assert(other.status === "needs_reset" && other.reasons.includes("example_updated"),
      "refreshing one saved run keeps the other run from using outdated controls");
    const manifest = JSON.parse(readFileSync(generated,"utf8"));
    const tomato = refreshed.goofs.find(g => g.id === "tomato-throw");
    assert(manifest.fingerprints.treeSha256 === tomato.treeSha256, "generated manifest belongs to the updated copy");
    assert((await desktop.rpc("instances.get",saved)).state.hits === 0, "fresh state replaces progress after confirmation");
    await click("Stop live goof");
    await resume();
    await screen("updated example resumes", running);
  } finally {
    await desktop.close();
    rmSync(curated, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true });
  }
}
