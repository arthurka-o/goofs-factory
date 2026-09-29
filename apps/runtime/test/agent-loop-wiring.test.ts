import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { agentLoopTools } from "../src/goof/generation";

/**
 * Which codegen pipeline a run took, and that every entry point says so.
 *
 * This exists because the answer is invisible from the outside. A v1 run and a v2 run both
 * produce bundles; nothing in a run's output, its events or its timing distinguishes "the model
 * consulted a tool" from "the model was handed the whole surface". So a battery run through
 * `generate-web` measured **v1** for a week while every artifact it wrote was filed under a
 * `v2-first-shot` tag, and the number it produced could not be attributed to anything.
 *
 * Two halves, because they fail differently: the helper is behaviour, and the call sites are
 * wiring. A green helper with a call site that never calls it is exactly the bug above.
 */

const RUNTIME_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("the v2 agent loop is the default", () => {
  test("codegenTools is passed unless GOOF_AGENT_LOOP says otherwise", () => {
    const before = process.env.GOOF_AGENT_LOOP;
    delete process.env.GOOF_AGENT_LOOP;
    try {
      assert.ok(agentLoopTools().length > 0, "v2 is the default; the registry must be non-empty");
    } finally {
      if (before === undefined) delete process.env.GOOF_AGENT_LOOP;
      else process.env.GOOF_AGENT_LOOP = before;
    }
  });

  test("GOOF_AGENT_LOOP=off is the A/B lever, and empties it", () => {
    const before = process.env.GOOF_AGENT_LOOP;
    process.env.GOOF_AGENT_LOOP = "off";
    try {
      // Empty is the whole contract: `runGeneration` reads `deps.tools.length > 0` to decide
      // between `runAgent` and the v1 one-shot path, so an empty list *is* v1.
      assert.deepEqual(agentLoopTools(), []);
    } finally {
      if (before === undefined) delete process.env.GOOF_AGENT_LOOP;
      else process.env.GOOF_AGENT_LOOP = before;
    }
  });

  test("every GenerationJobs in apps/runtime is built with the helper", async () => {
    // Sources, not instances: the failure is a constructor call that forgot a field, and only
    // a source-level check sees a site that was never executed by this suite.
    const sites = [
      "src/index.ts",
      "scripts/generate-web.ts",
      "scripts/revise-web.ts",
    ];
    for (const site of sites) {
      const source = await readFile(join(RUNTIME_ROOT, site), "utf8");
      const constructions = source.match(/new GenerationJobs\(/g) ?? [];
      assert.equal(constructions.length, 1, `${site} should build exactly one GenerationJobs`);
      const from = source.indexOf("new GenerationJobs(");
      const args = source.slice(from, from + 600);
      assert.match(
        args,
        /tools: agentLoopTools\(\)|tools,/,
        `${site} builds GenerationJobs without tools — it will silently take the v1 path`
      );
    }
  });
});
