// Read-only inspection of a creation job's pinned base and staged candidate.
// The profile root is the trusted anchor; every path below it is checked component by component.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_TREE_FILES = 4096;
const MAX_TREE_BYTES = 64 * 1024 * 1024;
const MAX_PATH_LEN = 256;
const MAX_PATH_DEPTH = 16;
const ACCEPTANCE_FILE = "logic.test.ts";
const GOOF_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CANDIDATE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const SAFETY_ISSUES = new Set(["symlink_rejected", "path_too_long", "path_too_deep", "path_invalid"]);
const SKIP_DIRS = new Set([".git", "node_modules"]);
const SKIP_FILES = new Set(["manifest.json", "lineage.json", "panel.json"]);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function normalizeDigest(value) {
  if (typeof value !== "string") return null;
  const bare = value.trim().replace(/^sha256:/i, "").toLowerCase();
  return SHA256.test(bare) ? bare : null;
}

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function token(value, pattern = /^[a-z][a-z0-9_.:-]{0,63}$/) {
  return typeof value === "string" && pattern.test(value) ? value : null;
}

export function normalizeRelative(value) {
  if (typeof value !== "string" || !value || value.length > MAX_PATH_LEN) return null;
  if (value.startsWith("/") || value.includes("\\") || value.includes("\0")) return null;
  const parts = value.split("/");
  if (parts.length > MAX_PATH_DEPTH) return null;
  if (parts.some((part) => !part || part === "." || part === ".." || /[\u0000-\u001f]/.test(part))) return null;
  return parts.join("/");
}

function readBounded(path, max = MAX_FILE_BYTES) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) return { ok: false, code: "not_file" };
    if (stat.size > max) return { ok: false, code: "too_large", size: stat.size };
    const buffer = Buffer.allocUnsafe(Math.min(stat.size, max) + 1);
    let read = 0;
    while (read < buffer.length) {
      const count = readSync(fd, buffer, read, buffer.length - read, null);
      if (count === 0) break;
      read += count;
    }
    if (read !== stat.size || read > max) return { ok: false, code: "too_large", size: read };
    return { ok: true, bytes: buffer.subarray(0, read), size: stat.size };
  } catch (error) {
    return { ok: false, code: error?.code === "ELOOP" ? "symlink" : "io" };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function chain(root, parts) {
  let current = root;
  let meta;
  for (const part of parts) {
    current = join(current, part);
    try {
      meta = lstatSync(current);
    } catch (error) {
      return { path: current, missing: error?.code === "ENOENT" };
    }
    if (meta.isSymbolicLink()) return { path: current, symlink: true };
  }
  return { path: current, meta };
}

function walkTree(root, skipFiles) {
  const files = [];
  const issues = [];
  let total = 0;
  const stack = [{ dir: root, prefix: "" }];
  while (stack.length) {
    const { dir, prefix } = stack.pop();
    let names;
    try {
      names = readdirSync(dir).sort();
    } catch {
      issues.push("read_failed");
      continue;
    }
    for (const name of names) {
      const full = join(dir, name);
      const relative = prefix ? `${prefix}/${name}` : name;
      if (relative.length > MAX_PATH_LEN) { issues.push("path_too_long"); continue; }
      if (relative.split("/").length - 1 > MAX_PATH_DEPTH) { issues.push("path_too_deep"); continue; }
      if (/[\u0000-\u001f\\]/.test(name)) { issues.push("path_invalid"); continue; }
      let meta;
      try {
        meta = lstatSync(full);
      } catch {
        issues.push("read_failed");
        continue;
      }
      if (meta.isSymbolicLink()) { issues.push("symlink_rejected"); continue; }
      if (meta.isDirectory()) {
        if (!SKIP_DIRS.has(name)) stack.push({ dir: full, prefix: relative });
        continue;
      }
      if (!meta.isFile() || skipFiles.has(relative) || skipFiles.has(name)) continue;
      if (files.length >= MAX_TREE_FILES || total + meta.size > MAX_TREE_BYTES) { issues.push("tree_too_large"); return { files, total, issues }; }
      const read = readBounded(full);
      if (!read.ok) {
        if (read.code === "too_large") { issues.push("file_too_large"); return { files, total, issues }; }
        issues.push(read.code === "symlink" ? "symlink_rejected" : "read_failed");
        continue;
      }
      total += read.bytes.length;
      files.push({ path: relative, bytes: read.bytes, size: read.size });
    }
  }
  files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  return { files, total, issues };
}

function treeDigest(files) {
  const hasher = createHash("sha256");
  for (const file of files) {
    hasher.update(file.path, "utf8");
    hasher.update(Buffer.from([0]));
    hasher.update(sha256(file.bytes), "utf8");
    hasher.update(Buffer.from([10]));
  }
  return hasher.digest("hex");
}

function fileMap(files) {
  return new Map(files.map((file) => [file.path, file.bytes]));
}

export function validGoofId(value) {
  return token(value, GOOF_ID) !== null;
}

export function readGoofTree(root) {
  if (!lstatSync(root).isDirectory()) throw new Error("expected a goof directory");
  const { files, issues } = walkTree(root, SKIP_FILES);
  const { manifest } = manifestOf(files);
  if (issues.length || !validGoofId(manifest?.id)) throw new Error("invalid or unsafe goof tree");
  return { id: manifest.id, files, digest: treeDigest(files) };
}

function manifestOf(files) {
  const file = files.find((entry) => entry.path === "goof.json");
  if (!file) return { manifest: null, invalid: false };
  try {
    return { manifest: JSON.parse(file.bytes.toString("utf8")), invalid: false };
  } catch {
    return { manifest: null, invalid: true };
  }
}

// Rename updates only goof.json. Take its actual bytes from the archive and recheck the complete pinned tree.
function renamedManifest(profile, goofId, expected, name, walk, safety) {
  const dir = chain(profile, ["backups", "goofs", goofId]);
  if (dir.symlink) return safety("symlink_rejected");
  if (!dir.meta?.isDirectory() || !expected || !name) return;
  const matches = readdirSync(dir.path).filter(n => /^\d+-[a-f0-9]{12}$/.test(n) && n.endsWith(expected.slice(0, 12)));
  const prior = manifestOf(walk.files).manifest;
  if (!prior || prior.name === name || !matches.length) return;
  const next = chain(dir.path, [matches.sort().at(-1), "goof.json"]);
  if (next.symlink) return safety("symlink_rejected");
  if (!next.meta?.isFile()) return;
  const target = walk.files.find(f => f.path === "goof.json");
  const read = readBounded(next.path);
  if (!read.ok || walk.total - target.size + read.size > MAX_TREE_BYTES) return;
  const replacement = { path: target.path, bytes: read.bytes, size: read.size };
  if (!isDeepStrictEqual(manifestOf([replacement]).manifest, { ...prior, name })) return;
  walk.total += read.size - target.size;
  Object.assign(target, replacement);
}

export function jobMode(request) {
  const entry = object(request) ?? {};
  if (entry.mode === "create" || entry.mode === "revise") return entry.mode;
  return entry.baseContract ? "revise" : "create";
}

export function inspectArtifacts({ profileDir: profile, job, request, result, contract, candidate: candidateRecord, workspace, goofContracts, baseCandidate }) {
  const reasons = new Set();
  const safety = new Set();
  const addReason = (code) => reasons.add(code);
  const addSafety = (code) => safety.add(code);
  const evidence = {};
  const inputs = { base: null, candidate: null, acceptance: null };
  const applyIssues = (issues, fallback) => {
    for (const issue of issues) {
      if (SAFETY_ISSUES.has(issue)) addSafety(issue);
      else addReason(fallback ?? issue);
    }
  };

  const jobGoofId = job.goof_id ?? result?.goofId;
  const jobCandidateId = result?.candidateId;
  const mode = jobMode(request);
  if (request?.mode !== undefined && !["create", "revise"].includes(request.mode)) addReason("mode_invalid");
  if (request?.mode === "create" && request.baseContract) addReason("mode_inconsistent");
  const baseContract = object(request?.baseContract);
  for (const entry of [contract, baseContract]) {
    if (typeof entry?.acceptanceSource === "string" && sha256(entry.acceptanceSource) !== normalizeDigest(entry.acceptanceDigest)) {
      addReason("contract_digest_mismatch");
    }
  }

  const goofId = typeof jobGoofId === "string" ? jobGoofId : typeof candidateRecord?.goofId === "string" ? candidateRecord.goofId : null;
  const candidateId = typeof candidateRecord?.id === "string" ? candidateRecord.id : typeof jobCandidateId === "string" ? jobCandidateId : null;
  if (goofId !== null && (typeof goofId !== "string" || !GOOF_ID.test(goofId))) return { unsafe: true, reasons: ["goof_id_invalid"] };
  if (candidateId !== null && !CANDIDATE_ID.test(candidateId)) addSafety("candidate_id_invalid");
  if (candidateRecord && candidateRecord.id !== jobCandidateId) addReason("candidate_job_mismatch");
  if (candidateRecord && jobGoofId && candidateRecord.goofId !== jobGoofId) addReason("candidate_goof_mismatch");
  if (candidateRecord && mode === "create" && candidateRecord.kind !== "draft") addReason("revision_mode_mismatch");
  if (mode === "revise" && candidateRecord && candidateRecord.kind !== "regeneration") addReason("revision_kind_mismatch");

  const expectedRoot = profile && goofId && candidateId && GOOF_ID.test(goofId) && CANDIDATE_ID.test(candidateId) ? join(profile, "candidates", goofId, candidateId) : null;
  const absolute = (value) => (typeof value === "string" && isAbsolute(value) ? resolve(value) : null);
  let candidateContained = Boolean(expectedRoot);
  if (candidateRecord) {
    if (!expectedRoot) {
      addSafety("candidate_root_invalid");
      candidateContained = false;
    } else {
      const root = absolute(candidateRecord.root);
      if (!root) { addSafety("candidate_root_invalid"); candidateContained = false; }
      else if (root !== expectedRoot) { addSafety("candidate_root_mismatch"); candidateContained = false; }
      if (absolute(candidateRecord.source) !== join(expectedRoot, "source")) { addSafety("candidate_source_path_mismatch"); candidateContained = false; }
      if (absolute(candidateRecord.artifacts) !== join(expectedRoot, "artifacts")) addSafety("candidate_artifacts_path_mismatch");
      if (candidateRecord.scratch !== undefined && absolute(candidateRecord.scratch) !== join(expectedRoot, "scratch")) addSafety("candidate_scratch_path_mismatch");
    }
  }

  const candidateEvidence = {
    present: Boolean(candidateRecord),
    id: CANDIDATE_ID.test(candidateRecord?.id ?? "") ? candidateRecord.id : null,
    goofId: GOOF_ID.test(candidateRecord?.goofId ?? "") ? candidateRecord.goofId : null,
    kind: token(candidateRecord?.kind),
    status: token(candidateRecord?.status),
    baseVersion: /^[0-9A-Za-z.+-]{1,32}$/.test(candidateRecord?.baseVersion ?? "") ? candidateRecord.baseVersion : null,
    baseTreeSha256: normalizeDigest(candidateRecord?.baseTreeSha256),
    rootContained: candidateRecord ? candidateContained : null,
    source: null, artifacts: null, acceptance: null, proposed: null,
  };
  if (candidateRecord?.status === "rejected") addReason("candidate_rejected");
  if (candidateRecord && !["staging", "ready", "failed", "accepted", "rejected"].includes(candidateRecord.status)) addReason("candidate_status_invalid");

  const contractRows = (Array.isArray(goofContracts) ? goofContracts : []).map(object).filter(Boolean);
  const recordedAcceptance = (expected, version) => {
    const rows = version === null || version === undefined ? contractRows : contractRows.filter((row) => row.version === version);
    for (const row of rows) {
      if (typeof row.acceptance_source !== "string") continue;
      const digest = sha256(Buffer.from(row.acceptance_source, "utf8"));
      if (digest === expected) return { digest, chars: [...row.acceptance_source].length };
    }
    return { digest: null, chars: 0 };
  };

  const baseExpected = mode === "revise" || Boolean(baseContract);
  const baseEvidence = { expected: baseExpected, checked: false, available: false, source: null, version: null, expectedVersion: candidateEvidence.baseVersion, treeSha256: null, expectedTreeSha256: candidateEvidence.baseTreeSha256, treeMatches: null, files: null, bytes: null, acceptance: null };
  if (baseExpected && !goofId) addReason("base_goof_missing");
  else if (baseExpected && !GOOF_ID.test(goofId)) addReason("base_goof_invalid");
  else if (baseExpected && profile && goofId) {
    baseEvidence.checked = true;
    // Only the default profile can point outside itself, and only at the desktop's configured workspace.
    const live = !baseCandidate && profile === join(homedir(), ".local", "share", "goofs-factory");
    const anchor = live ? resolve(process.env.GOOFS_WORKSPACE || join(homedir(), "Goofs")) : profile;
    const parts = baseCandidate ? ["candidates", goofId, baseCandidate.id, "source"] :
      live ? ["goofs", goofId] : ["workspace", "goofs", goofId];
    const target = join(anchor, ...parts);
    baseEvidence.source = baseCandidate ? "accepted_candidate" : live ? "desktop_workspace" : "profile_workspace";
    if (baseCandidate && (!CANDIDATE_ID.test(baseCandidate.id) || absolute(baseCandidate.source) !== target ||
        absolute(baseCandidate.root) !== join(profile, "candidates", goofId, baseCandidate.id))) addSafety("base_candidate_path_mismatch");
    else if (!workspace?.path) addReason("base_workspace_missing");
    else if (!baseCandidate && workspace.path !== target) addReason("base_external");
    else {
      const located = chain(anchor, parts);
      if (located.symlink) addSafety("symlink_rejected");
      else if (located.missing || !located.meta?.isDirectory()) addReason("base_missing");
      else {
        baseEvidence.available = true;
        const walk = walkTree(located.path, SKIP_FILES);
        applyIssues(walk.issues);
        if (baseCandidate && treeDigest(walk.files) !== baseCandidate.original) addReason("base_changed");
        else if (baseCandidate && baseCandidate.original !== baseEvidence.expectedTreeSha256 && !walk.issues.length) {
          renamedManifest(profile, goofId, baseEvidence.expectedTreeSha256, baseContract?.name, walk, addSafety);
          baseEvidence.renamed = true;
        }
        const digest = treeDigest(walk.files);
        baseEvidence.treeSha256 = digest;
        baseEvidence.files = walk.files.length;
        baseEvidence.bytes = walk.total;
        baseEvidence.treeMatches = baseEvidence.expectedTreeSha256 ? digest === baseEvidence.expectedTreeSha256 : null;
        if (!baseEvidence.expectedTreeSha256) addReason("base_pin_missing");
        else if (digest !== baseEvidence.expectedTreeSha256) addReason("base_changed");
        const { manifest, invalid } = manifestOf(walk.files);
        if (invalid || !manifest) addReason("base_manifest_invalid");
        if (manifest?.id && manifest.id !== goofId) addReason("base_goof_mismatch");
        const version = typeof manifest?.version === "string" ? manifest.version : "0.0.0";
        baseEvidence.version = /^[0-9A-Za-z.+-]{1,32}$/.test(version) ? version : null;
        if (!baseEvidence.expectedVersion || baseEvidence.version !== baseEvidence.expectedVersion ||
            workspace.version !== baseEvidence.expectedVersion) addReason("base_version_mismatch");
        if (normalizeDigest(workspace.digest) !== digest) addReason("workspace_digest_mismatch");
        const expectedAcceptance = normalizeDigest(baseContract?.acceptanceDigest);
        if (expectedAcceptance) {
          const acceptance = walk.files.find((file) => file.path === ACCEPTANCE_FILE);
          const fileDigest = acceptance ? sha256(acceptance.bytes) : null;
          const recorded = recordedAcceptance(expectedAcceptance, baseEvidence.expectedVersion);
          baseEvidence.acceptance = { expectedDigest: expectedAcceptance, fileDigest, recordedDigest: recorded.digest, recordedChars: recorded.chars };
          if (!acceptance) addReason("base_acceptance_missing");
          else if (fileDigest !== expectedAcceptance || recorded.digest !== expectedAcceptance) addReason("base_acceptance_mismatch");
        }
        if (baseEvidence.treeMatches === true && walk.issues.length === 0) inputs.base = { treeSha256: digest, files: fileMap(walk.files) };
      }
    }
  } else if (!baseExpected && candidateEvidence.baseTreeSha256) addReason("base_unexpected");
  evidence.base = baseEvidence;

  const candidateInput = () => (inputs.candidate ??= { treeSha256: null, files: null, artifacts: new Map(), proposed: new Map() });
  if (candidateRecord) {
    if (candidateContained && expectedRoot && profile) {
      const sourceLocated = chain(profile, ["candidates", goofId, candidateId, "source"]);
      if (sourceLocated.symlink) addSafety("symlink_rejected");
      else if (sourceLocated.missing || !sourceLocated.meta?.isDirectory()) addReason("candidate_source_missing");
      else {
        const walk = walkTree(sourceLocated.path, SKIP_FILES);
        applyIssues(walk.issues, "candidate_tree_unreadable");
        const digest = treeDigest(walk.files);
        const expected = normalizeDigest(candidateRecord.report?.treeSha256);
        candidateEvidence.source = { available: true, files: walk.files.length, bytes: walk.total, treeSha256: digest, expectedTreeSha256: expected, matches: expected ? digest === expected : null };
        if (!expected) addReason("candidate_tree_missing");
        else if (digest !== expected) addReason("candidate_tree_mismatch");
        const { manifest, invalid } = manifestOf(walk.files);
        if (invalid || !manifest) addReason("candidate_manifest_invalid");
        if (manifest?.id && manifest.id !== goofId) addReason("candidate_goof_mismatch");
        const acceptance = walk.files.find((file) => file.path === ACCEPTANCE_FILE);
        const acceptanceDigest = acceptance ? sha256(acceptance.bytes) : null;
        const expectedAcceptance = normalizeDigest(contract?.acceptanceDigest);
        const acceptanceEvidence = {
          digest: acceptanceDigest, expectedDigest: expectedAcceptance,
          matches: acceptanceDigest && expectedAcceptance ? acceptanceDigest === expectedAcceptance : null,
        };
        if (!acceptance) addReason("candidate_acceptance_missing");
        else if (!expectedAcceptance) addReason("acceptance_expected_missing");
        else if (acceptanceEvidence.matches !== true) addReason("acceptance_mismatch");
        candidateEvidence.acceptance = acceptanceEvidence;
        if (acceptance && acceptanceEvidence.matches === true) inputs.acceptance = { digest: acceptanceDigest, source: acceptance.bytes };
        const verifiedSource = expected && digest === expected && walk.issues.length === 0;
        const diff = object(candidateRecord.report?.testDiff);
        if (diff) {
          const relative = normalizeRelative(diff.file);
          const proposedPath = absolute(diff.proposedPath);
          const proposed = { pathContained: false, present: false, digest: null, expectedDigest: normalizeDigest(diff.proposedDigest), matches: null, approvedDigest: normalizeDigest(diff.approvedDigest), approvedMatches: null };
          if (!relative) addSafety("proposed_path_invalid");
          else if (!expectedRoot || proposedPath !== join(expectedRoot, "proposed", relative)) addSafety("proposed_path_mismatch");
          else {
            proposed.pathContained = true;
            const located = chain(expectedRoot, ["proposed", ...relative.split("/")]);
            const read = located.symlink ? { ok: false, code: "symlink" } : readBounded(proposedPath);
            if (!read.ok) {
              if (read.code === "symlink") addSafety("symlink_rejected");
              else if (read.code === "too_large") addReason("file_too_large");
              else addReason("proposed_missing");
            } else {
              proposed.present = true;
              proposed.digest = sha256(read.bytes);
              proposed.matches = proposed.expectedDigest ? proposed.digest === proposed.expectedDigest : null;
              const approved = walk.files.find((file) => file.path === relative);
              proposed.approvedMatches = approved && proposed.approvedDigest ? sha256(approved.bytes) === proposed.approvedDigest : null;
              if (!proposed.expectedDigest) addReason("proposed_digest_missing");
              else if (proposed.matches !== true) addReason("proposed_mismatch");
              if (proposed.approvedDigest && proposed.approvedMatches !== true) addReason("approved_test_mismatch");
              if (proposed.matches === true) candidateInput().proposed.set(relative, read.bytes);
            }
          }
          candidateEvidence.proposed = proposed;
        }
        if (verifiedSource) {
          const entry = candidateInput();
          entry.treeSha256 = digest;
          entry.files = fileMap(walk.files);
        }
      }
    } else if (!candidateContained) addReason("candidate_unavailable");

    const artifactsEvidence = { available: false, logic: null, view: null, panel: null };
    if (candidateContained && expectedRoot && profile) {
      const artifactsLocated = chain(profile, ["candidates", goofId, candidateId, "artifacts"]);
      if (artifactsLocated.symlink) addSafety("symlink_rejected");
      else if (artifactsLocated.missing || !artifactsLocated.meta?.isDirectory()) {
        if (candidateRecord.report?.checks?.logicBundle || candidateRecord.report?.checks?.viewBundle) addReason("candidate_artifacts_missing");
      } else {
        artifactsEvidence.available = true;
        const checkArtifact = (name, expected) => {
          const entry = object(expected);
          const path = join(artifactsLocated.path, name);
          const read = readBounded(path);
          const out = { present: read.ok, expectedDigest: normalizeDigest(entry?.digest), digest: read.ok ? sha256(read.bytes) : null, expectedBytes: Number.isInteger(entry?.byteLength) ? entry.byteLength : null, bytes: read.ok ? read.bytes.length : null, matches: null };
          if (entry) {
            if (entry.outFile !== undefined && absolute(entry.outFile) !== path) addSafety("artifact_path_mismatch");
            if (!read.ok) {
              if (read.code === "symlink") addSafety("symlink_rejected");
              else if (read.code === "too_large") addReason("artifact_too_large");
              else addReason("artifact_missing");
            } else {
              out.matches = out.expectedDigest ? out.digest === out.expectedDigest && (out.expectedBytes === null || out.expectedBytes === out.bytes) : null;
              if (!out.expectedDigest) addReason("artifact_digest_missing");
              else if (!out.matches) addReason("artifact_mismatch");
              if (out.matches) candidateInput().artifacts.set(name, read.bytes);
            }
          }
          return out;
        };
        artifactsEvidence.logic = checkArtifact("logic.js", candidateRecord.report?.checks?.logicBundle);
        artifactsEvidence.view = checkArtifact("view.js", candidateRecord.report?.checks?.viewBundle);
        const panel = readBounded(join(artifactsLocated.path, "panel.json"));
        artifactsEvidence.panel = { present: panel.ok, digest: panel.ok ? sha256(panel.bytes) : null, bytes: panel.ok ? panel.bytes.length : null };
      }
    }
    candidateEvidence.artifacts = artifactsEvidence;
  }

  evidence.candidate = candidateEvidence;
  evidence.artifactsVerified = reasons.size === 0 && safety.size === 0;
  evidence.safety = { ok: safety.size === 0, issues: [...safety].sort() };
  return { evidence, reasons: [...reasons].sort(), inputs, unsafe: safety.size > 0 };
}
