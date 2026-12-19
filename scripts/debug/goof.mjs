import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { openDesktop } from "./desktop.mjs";
import { redactValue } from "./redact.mjs";

export function goofIdFromSource(sourceDir) {
  const dir = resolve(sourceDir);
  const manifestPath = join(dir, "goof.json");
  if (!existsSync(manifestPath)) throw new Error("goof.json not found in " + dir);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new Error("goof.json is not valid JSON: " + error.message);
  }
  const id = typeof manifest.id === "string" && manifest.id.trim() ? manifest.id.trim() : basename(dir);
  return { id, manifest };
}

export function copyGoofSource(profile, sourceDir, goofId) {
  const dest = join(profile, "workspace", "goofs", goofId);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(join(profile, "workspace", "goofs"), { recursive: true });
  cpSync(resolve(sourceDir), dest, { recursive: true });
  return dest;
}

export async function validateSource(sourceDir, options = {}) {
  const source = resolve(sourceDir);
  if (!existsSync(source)) throw new Error("source directory not found: " + source);
  const { id } = goofIdFromSource(source);
  const session = await openDesktop({
    profile: options.profile ?? "new",
    keep: options.keep,
    prefix: "goofs-debug-validate-",
    beforeStart(profile) {
      copyGoofSource(profile, source, id);
    },
  });
  try {
    const validation = await session.desktop.rpc("goofs.validate", { goofId: id });
    const report = validation.report ?? {};
    const checks = report.checks ?? {};
    const summary = {
      goofId: id,
      ok: Boolean(validation.ok),
      status: validation.status ?? null,
      origin: validation.origin ?? null,
      readOnly: Boolean(validation.read_only),
      stale: Boolean(validation.stale),
      sidecar: checks.sidecar ?? null,
      errors: checks.errors ?? [],
      diagnostics: report.diagnostics ?? [],
      tests: (report.tests ?? []).map((test) => ({
        id: test.id,
        status: test.status,
        message: test.message ?? null,
      })),
      scenarioCount: (report.scenarios ?? []).length,
      testHost: report.testHost ?? null,
      previewStatus: report.previewStatus ?? null,
      checks: {
        validate: checks.validate?.ok ?? null,
        typecheck: checks.typecheck?.ok ?? null,
        lint: checks.lint?.ok ?? null,
      },
    };
    return { summary: redactValue(summary), ok: Boolean(validation.ok) };
  } finally {
    await session.close();
  }
}
