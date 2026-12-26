import { spawnSync } from "node:child_process";
import { chmodSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cargoEnv, ensureReleaseDesktopBuilt, repoRoot } from "../lib/desktop.mjs";
import { checkPackagedVerifier } from "../lib/packaged-verifier.mjs";
import { assert, tempDir } from "../lib/util.mjs";

function walk(dir, predicate, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".git") continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path, predicate, out);
    else if (predicate(path)) out.push(path);
  }
  return out;
}

function read(path) {
  return readFileSync(join(repoRoot, path), "utf8");
}

function runNode(script, args = [], timeout = 120_000) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: repoRoot, encoding: "utf8", timeout,
  });
  assert(result.status === 0, script + " exited " + result.status + ": " + (result.stderr || result.stdout).slice(-1200));
  return result;
}

function rejectBadVerifier(version) {
  const cache = tempDir("goofs-e2e-bad-checker-");
  try {
    const zip = `electron-v${version}-${process.platform}-${process.arch}.zip`;
    writeFileSync(join(cache, zip), "truncated archive");
    for (const [arch, reason] of [[process.arch, "checksum mismatch"], ["unsupported", "Unsupported overlay checker target"]]) {
      const script = `
        Object.defineProperty(process, "arch", { value: process.argv[1] });
        const { packageVerifier } = await import("./scripts/package-verifier.mjs");
        await packageVerifier(process.env.GOOFS_VERIFIER_CACHE);
      `;
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, arch], {
        cwd: repoRoot, env: { ...process.env, GOOFS_VERIFIER_CACHE: cache }, encoding: "utf8", timeout: 10_000,
      });
      assert(result.status === 1 && result.stderr.includes(reason), "packaging refuses " + reason);
      assert(readdirSync(cache).join() === zip, "a rejected checker leaves no staged files");
    }
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

export default async function run() {
  runNode("scripts/guardrails/run.mjs");
  runNode("scripts/generate.mjs", ["--check"]);
  const releaseBin = ensureReleaseDesktopBuilt();

  if (process.platform !== "win32") {
    const profile = tempDir("goofs-e2e-staging-");
    const out = join(profile, "resources");
    try {
      const stage = () => runNode("scripts/stage-resources.mjs", ["--out", out], 420_000);
      const probe = () => spawnSync(releaseBin, ["--profile", profile, "--check-overlay"], {
        env: { ...process.env, HOME: profile, XDG_CONFIG_HOME: profile }, encoding: "utf8", timeout: 20000,
      });
      stage();
      const node = join(out, "node", "bin", "node");
      const esbuild = join(out, "node_modules", "@esbuild", process.platform + "-" + process.arch, "bin", "esbuild");
      for (const binary of [node, esbuild]) {
        chmodSync(binary, 0o600);
        stage();
        assert(spawnSync(binary, ["--version"]).status === 0, "staging repairs lost execute permission: " + binary);
      }
      const checker = join(out, "verifier");
      rejectBadVerifier(JSON.parse(readFileSync(join(checker, "resources/app/package.json"))).version);
      const icu = join(checker, "icudtl.dat");
      const size = statSync(icu).size;
      renameSync(icu, join(checker, "absent"));
      assert(probe().status === 1, "desktop rejects an incomplete checker");
      stage();
      assert(statSync(icu).size === size && size > 0, "staging replaces missing checker data");
      writeFileSync(icu, "");
      stage();
      assert(statSync(icu).size === size, "staging replaces empty checker data");
      const result = probe();
      assert(result.status === 0 && result.stdout.trim() === "Overlay check passed", "desktop uses the repaired checker");
      assert(readdirSync(profile).join() === "resources", "the checker probe runs without starting the app");
      checkPackagedVerifier(checker);
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  }

  const goofSources = walk(join(repoRoot, "goofs"), (path) => /\.(ts|tsx)$/.test(path));
  assert(goofSources.length >= 15, "curated goofs include TypeScript sources");
  const forbidden = [
    [/\beval\s*\(/, "eval"],
    [/new\s+Function\b/, "new Function"],
    [/XMLHttpRequest/, "XMLHttpRequest"],
    [/document\.cookie/, "document.cookie"],
    [/localStorage|sessionStorage/, "web storage"],
    [/dangerouslySetInnerHTML/, "dangerouslySetInnerHTML"],
    [/\bfetch\s*\(/, "fetch"],
    [/https?:\/\/(?!127\.0\.0\.1|localhost)/, "remote URL"],
  ];
  for (const path of goofSources) {
    const source = readFileSync(path, "utf8");
    for (const [pattern, label] of forbidden) {
      assert(!pattern.test(source), "curated goof " + path.slice(join(repoRoot, "goofs").length + 1) + " uses forbidden " + label);
    }
  }

  const trustedRuntime = ["shell.ts", "sandbox.ts", "scene.ts", "protocol.ts", "validate.ts", "csp.ts"].map((name) => "packages/overlay-runtime/src/" + name);
  for (const path of trustedRuntime) {
    const source = read(path);
    assert(!/\beval\s*\(|new\s+Function\s*\(/.test(source), path + " does not use dynamic code execution");
    assert(!/from\s+["']node:/.test(source), path + " has no Node builtin import");
  }
  const sandboxSource = read("packages/overlay-runtime/src/sandbox.ts");
  const sandboxMatch = sandboxSource.match(/setAttribute\(["']sandbox["'],\s*["']([^"']+)["']\)/);
  assert(sandboxMatch && sandboxMatch[1] === "allow-scripts", "view iframe sandbox is exactly allow-scripts");
  assert(!/allow-same-origin/.test(sandboxMatch?.[1] ?? ""), "iframe sandbox never grants same-origin");
  const cspSource = read("packages/overlay-runtime/src/csp.ts");
  assert(cspSource.includes("default-src 'none';") && cspSource.includes("connect-src 'none';") && cspSource.includes("frame-src 'none';") && cspSource.includes("worker-src 'none';"), "view CSP defaults to none and blocks network, frames and workers");
  assert(cspSource.includes("script-src 'nonce-") && cspSource.includes("frame-ancestors 'none';"), "view and shell CSP bind scripts to a nonce and refuse framing");
  const overlaySource = read("apps/desktop/src/overlay.rs");
  assert(overlaySource.includes("default-src 'none';") && overlaySource.includes("connect-src 'self' ws://127.0.0.1:") && overlaySource.includes("frame-ancestors 'none';"), "desktop overlay server sends a strict CSP");
  assert(overlaySource.includes("host_is_allowed") && overlaySource.includes("origin_is_allowed") && overlaySource.includes("fetch_site_is_allowed"), "loopback server checks Host, Origin and Sec-Fetch-Site");
  const simSource = read("apps/desktop/src/runner/sim.rs");
  assert(!simSource.includes('grants.allow(binding.action, "*")') && simSource.includes("GrantSet::empty()"), "the scenario runner starts without wildcard grants");
  assert(read("apps/desktop/src/instances.rs").includes("grants_for_digest") && read("apps/desktop/src/goofs/candidate.rs").includes("permissions: &authoring.permissions") &&
    read("apps/desktop/src/goofs/hooks.rs").includes("grants_for_digest(request.candidate_id, request.permissions)"), "scenario runs receive grants from manifest permissions");
  const metadataSource = read("packages/protocol/src/metadata.ts");
  assert(metadataSource.includes("HOST_BINDINGS") && metadataSource.includes("PANEL_NODE_SPECS") && metadataSource.includes("COMPONENT_CATALOG"), "protocol metadata is the single owner of host, panel and component metadata");
  assert(read("packages/goof-sdk/src/metadata.generated.ts") === read("packages/harness/src/metadata.generated.ts"), "the generated TS metadata is shared by the SDK and harness");
  const bindingsSource = read("apps/desktop/src/runner/bindings.rs");
  assert(bindingsSource.includes("goofs_protocol::HOST_BINDINGS") && !bindingsSource.includes("pub struct BindingDescriptor"), "runner bindings come from generated metadata");
  assert(read("apps/desktop/src/goofs/fingerprint.rs").includes("HOST_SURFACE_BINDING_IDS") && read("apps/desktop/src/goofs/panel.rs").includes("PANEL_NODE_SPECS"), "Rust host surface and panel props come from generated metadata");
  assert(read("packages/harness/src/compilePanel.ts").includes("./metadata.generated") && read("packages/goof-sdk/src/panel.ts").includes("./metadata.generated.js"), "TS panel validation and SDK props come from generated metadata");
  assert(read("packages/harness/prompts/view.md").includes("WebcamFrame") && read("packages/harness/prompts/panel.md").includes("`ui.list`"), "authoring prompts are generated from metadata");
  const curatedWorkspaceSource = read("apps/desktop/src/goofs/workspace.rs");
  assert(!curatedWorkspaceSource.includes("seed_builtins") && curatedWorkspaceSource.includes("refresh_curated_copies") && curatedWorkspaceSource.includes("materialize_builtin_for_path"), "curated goofs stay read-only until edit and copies refresh");
  const primitivesBridge = read("packages/overlay-primitives/src/bridge.ts");
  assert(!primitivesBridge.includes('result: { ok: true, code: "played" }') && primitivesBridge.includes('result: { ok: false, code: "unsupported" }'), "the standalone bridge does not fake audio success");
  assert(overlaySource.includes('.route("/pair", post(pair))') && overlaySource.includes("PairingRegistry"), "loopback server exchanges single-use pairing codes");
  for (const keyName of ["library.pub", "update.pub"]) {
    const key = read("packaging/keys/" + keyName).trim();
    assert(/^[0-9a-fA-F]{64}$/.test(key), "packaging ships a 32-byte hex " + keyName);
  }
  const stagingSource = read("scripts/stage-resources.mjs");
  assert(stagingSource.includes("packaging") && stagingSource.includes("library.pub") && stagingSource.includes("update.pub") && stagingSource.includes("process.platform"), "resource staging bundles trust keys and is platform aware");
  const serverSource = read("apps/desktop/src/integrations/server.rs");
  assert(serverSource.includes("ensure_manifest_policy") && serverSource.includes("install_update") && serverSource.includes("rollback_update") && serverSource.includes("MAX_UPDATE_AGE_MS"), "the server client enforces update rollback/freeze policy and installs with rollback");
  assert(read("scripts/package-desktop.mjs").includes("packageAppImage"), "Linux packaging produces a universal AppImage");
  const windows = read(".github/workflows/cross-os.yml");
  assert(windows.includes("runs-on: windows-") && windows.includes("cargo build --locked --release") &&
    windows.includes("node e2e/windows-package.mjs") && !windows.includes("test-tooling"),
    "Windows CI builds and launches the production package without test tooling");
  assert(read(".github/workflows/nightly.yml").includes("parked"), "nightly soak stays parked until release hardening");
  assert(read(".github/workflows/check.yml").includes("pnpm check"), "the Linux CI runs the typecheck and Rust check command");
  const coreSource = read("apps/desktop/src/core.rs");
  assert(coreSource.includes("allow_env_store") && coreSource.includes("cfg!(debug_assertions)") && coreSource.includes("GOOFS_FILE_SECRETS"), "the file-secret env override is gated to test and debug builds");
  assert(coreSource.includes("rotate_install_capability") && coreSource.includes("rotate_instance_capability"), "the install and instance capabilities are rotatable");

  const permissions = read("apps/desktop/src/agent/permissions.rs");
  assert(/policy\.push\(ACTION_SHELL,\s*"\*",\s*PermissionEffect::Deny\)/.test(permissions), "standard agent policy denies the shell");
  assert(/policy\.push\(ACTION_WRITE,\s*"\*",\s*PermissionEffect::Ask\)/.test(permissions), "standard agent policy asks for writes");
  assert(/policy\.push\(ACTION_DELETE,\s*"\*",\s*PermissionEffect::Ask\)/.test(permissions), "standard agent policy asks for deletes");
  assert(/policy\.push\(ACTION_READ,\s*"\*",\s*PermissionEffect::Allow\)/.test(permissions), "standard agent policy allows workspace reads");
  assert(/policy\.rules\.retain\(\|rule\| rule\.action != ACTION_SHELL\)/.test(permissions) && /policy\.push\(ACTION_SHELL,\s*"\*",\s*PermissionEffect::Ask\)/.test(permissions), "developer mode asks for shell instead of denying");
  const runnerMod = read("apps/desktop/src/runner/mod.rs");
  assert(/let mut effect = PermissionEffect::Deny;/.test(runnerMod) && /_ => GateDecision::Deny/.test(runnerMod), "capability gate fails closed for unmatched actions");
  assert(/denied \|= rule\.effect == PermissionEffect::Deny/.test(runnerMod) && /PermissionEffect::Deny => 2/.test(runnerMod) && /PermissionEffect::Ask => 1/.test(runnerMod), "capability gate implements deny over ask over allow");

  const cargo = read("apps/desktop/Cargo.toml");
  assert(/default\s*=\s*\["rune-ui"\]/.test(cargo), "default desktop features exclude test-tooling");
  assert(/test-tooling\s*=\s*\[\]/.test(cargo), "test-tooling is an opt-in feature");
  assert(/tooling\s*=\s*\["dep:rune",\s*"rune\/tooling",\s*"rune\/devtools"\]/.test(cargo), "Rune tooling and devtools are opt-in desktop features");
  const rootCargo = read("Cargo.toml");
  const runeLine = rootCargo.split("\n").find((line) => line.startsWith("rune = ")) || "";
  assert(!/"tooling"/.test(runeLine) && !/"devtools"/.test(runeLine), "workspace rune dependency excludes tooling and devtools");
  const runeTree = spawnSync("cargo", ["tree", "-p", "goofs-desktop", "-e", "features", "-i", "rune"], {
    cwd: repoRoot, env: cargoEnv(), encoding: "utf8", timeout: 120_000,
  });
  assert(runeTree.status === 0, "cargo tree inspects the default desktop feature graph");
  assert(!runeTree.stdout.includes('rune feature "tooling"') && !runeTree.stdout.includes('rune feature "devtools"'), "default desktop build excludes Rune tooling and devtools");
  const libSource = read("apps/desktop/src/lib.rs");
  assert(/#\[cfg\(feature = "test-tooling"\)\]\s*pub mod test_rpc;/.test(libSource), "test RPC module is feature gated");
  assert(/#\[cfg\(feature = "test-tooling"\)\]\s*if cli\.test_rpc \{/.test(libSource), "test RPC runner is feature gated");
  const cliSource = read("apps/desktop/src/cli.rs");
  assert(/#\[cfg\(not\(feature = "test-tooling"\)\)\][\s\S]*?TestToolingMissing/.test(cliSource), "CLI rejects test flags without test-tooling");
  const testRpcSource = read("apps/desktop/src/test_rpc.rs");
  assert(testRpcSource.includes("not_implemented") || testRpcSource.includes("default_registry"), "test RPC registry is isolated to the test channel");
  const desktopSource = read("apps/desktop/src/desktop.rs");
  assert(/#\[cfg\(feature = "test-tooling"\)\]\s*pub fn register_test_methods/.test(desktopSource), "desktop test methods are feature gated");

  const sidecarSource = read("apps/desktop/src/sidecar.rs");
  assert(sidecarSource.includes("bwrap") && sidecarSource.includes("--unshare-all") && sidecarSource.includes("--clearenv") && sidecarSource.includes("--tmpfs"), "sidecar jobs run under bwrap with masked home and cleared env");
  assert(sidecarSource.includes("max-old-space-size") && sidecarSource.includes("RLIMIT_CPU") && sidecarSource.includes("RLIMIT_NOFILE"), "sidecar jobs apply a heap cap and resource limits");
  assert(!sidecarSource.includes("find_checkout_root") && !sidecarSource.includes("GOOFS_NODE") && !sidecarSource.includes("GOOFS_SIDECAR"), "sidecar resolution relies on pinned resources, not node or checkout fallbacks");
  const sidecarJobSource = read("apps/desktop/src/goofs/sidecar_job.rs");
  assert(!sidecarJobSource.includes("find_checkout_root") && !sidecarJobSource.includes("GOOFS_NODE") && sidecarJobSource.includes("resolve_node"), "sidecar jobs resolve the pinned node runtime only");
  const workspaceSource = read("apps/desktop/src/goofs/workspace.rs");
  assert(!workspaceSource.includes("find_checkout_root"), "built-in goofs resolve from resources only");

  for (const flag of ["--test-mode", "--test-rpc"]) {
    const profile = tempDir("goofs-e2e-security-");
    try {
      const args = ["--headless", flag, "--profile", profile];
      if (flag === "--test-mode") args.push("--port", "0");
      const result = spawnSync(releaseBin, args, { encoding: "utf8", timeout: 10_000 });
      assert(result.status === 2, "release desktop rejects " + flag + " with exit 2");
      assert(!result.stdout.includes('"event":"ready"'), "release desktop does not start with " + flag);
      assert(/test-tooling/.test(result.stderr), "release desktop reports the missing test-tooling feature");
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  }

  const packaged = spawnSync(process.execPath, [join(repoRoot, "scripts", "debug.mjs"), "packaged-smoke", "--bin", releaseBin], {
    cwd: repoRoot, encoding: "utf8", timeout: 90_000,
  });
  assert(packaged.status === 0, "debug packaged-smoke exits 0: " + (packaged.stderr || packaged.stdout).slice(-800));
  const packagedReport = JSON.parse(packaged.stdout);
  assert(packagedReport.ok === true && packagedReport.ready === true && packagedReport.stayedAlive === true, "packaged smoke keeps the release-mode app alive after ready");
  assert(packagedReport.health && packagedReport.health.ok === true, "packaged smoke reads the health endpoint");
  assert(packagedReport.shutdown && packagedReport.shutdown.code === 0 && packagedReport.shutdown.signal === null, "packaged smoke shuts the app down gracefully on SIGTERM");
  assert(packagedReport.rejectedTestMode === true, "packaged smoke confirms release mode rejects test flags");
  assert(packagedReport.profileRemoved === true, "packaged smoke removes its throwaway profile");

  const flowDir = join(repoRoot, "e2e", "flows");
  const flowFiles = readdirSync(flowDir).filter((name) => name.endsWith(".mjs")).sort();
  const expectedFlows = [
    "agent-codemode.mjs", "audio-lifecycle.mjs", "beta-access.mjs", "beta-desktop.mjs",
    "beta-goofs.mjs", "beta-quota.mjs", "beta-reports.mjs", "collections.mjs", "creation-background.mjs", "creation-brainstorm.mjs",
    "creation-flow.mjs", "creation-foundation.mjs", "creation-preview-recovery.mjs", "curated-refresh.mjs", "debug-tooling.mjs",
    "desktop-launcher.mjs", "desktop-server.mjs", "desktop-smoke.mjs", "goofs-sharing.mjs",
    "host-timers.mjs", "live-integrations.mjs", "obs-placement.mjs", "obs-twitch-usage.mjs",
    "overlay-scene.mjs", "panel-composition.mjs", "perf-soak.mjs", "postgres-migrations.mjs", "qa-revision.mjs", "rehearsal.mjs",
    "rune-ui.mjs", "security-behavior.mjs", "security-guardrails.mjs", "server.mjs", "sqlite-migrations.mjs", "studio-setup.mjs",
    "tomato-studio.mjs", "trigger-contract.mjs",
  ];
  assert(JSON.stringify(flowFiles) === JSON.stringify(expectedFlows), "the e2e suite holds the expected flows");
  for (const file of flowFiles) {
    const source = readFileSync(join(flowDir, file), "utf8");
    assert(/export\s+default\s+async\s+function/.test(source), file + " exports a default async flow");
  }
  const e2eSources = walk(join(repoRoot, "e2e"), (path) => path.endsWith(".mjs") && !path.includes("node_modules"));
  for (const path of e2eSources) {
    const source = readFileSync(path, "utf8");
    assert(!/waitForTimeout\s*\(/.test(source), path + " has no fixed playwright waitForTimeout");
    assert(!/\bsleep\s*\(/.test(source), path + " has no fixed sleep helper");
  }
  const runSource = read("e2e/run.mjs");
  assert(runSource.includes("flows") && runSource.includes("filter"), "run.mjs discovers flows and supports a filter");
}
