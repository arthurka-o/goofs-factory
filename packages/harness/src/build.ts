/**
 * Unit F. A fresh build: the gates, the tests, the bundle, and repair through a session.
 *
 * The order is the design. The description is judged before anything is drafted; the sentences the
 * streamer wrote are judged before any code is written for them; and `logic.test.ts` is written by
 * its own call and injected into the bundle, so no call that can change the code can change what
 * the code is held to.
 */
import { BUNDLE_TEST } from "@goofs/goof-sdk";
import type { z } from "zod";
import type { BuildResult, Harness, HarnessDeps } from "./api";
import { CAPS } from "./caps";
import { createCheck } from "./checks";
import { addUsage, type BundleFiles, type Problem, type Scenario, type Usage } from "./ports";
import { failingScenarioNames } from "./problems";
import { formatExample, formatFiles, formatProblemList, formatScenarios, renderPrompt } from "./prompts";
import {
  bundleAnswerToFiles,
  bundleSchema,
  changelogSchema,
  missingScenarioCases,
  normalizeCaveats,
  normalizeChangelog,
  normalizeScenarioTriage,
  normalizeScenarios,
  normalizeTriage,
  scenarioTriageSchema,
  scenariosSchema,
  stripFence,
  testsSchema,
  triageReport,
  triageSchema,
} from "./schemas";
import { createSession } from "./session";
import { runStage, type StageContext, type StageSpec } from "./stage";
import { deriveSurface } from "./surface";
import { typecheckTestsFile } from "./typecheck";

const NOTHING_TO_BUILD: Problem = {
  file: "",
  line: 0,
  message: "There is nothing to build against: no sentence describes what this goof should do.",
};

const check = createCheck();

export function createBuild(
  deps: HarnessDeps,
  open: Harness["open"] = createSession(deps)
): Harness["build"] {
  return async ({ description, platforms, scenarios: submitted, override, signal, emit }) => {
    const ctx: StageContext = { model: deps.model, emit, signal };
    // Derived once: a compiler program per package, and the same bytes for every stage that shows
    // them — which is also what lets a vendor's prefix cache serve the two code stages.
    const slots = { ...deriveSurface(platforms), example: formatExample(deps.example) };
    const gate = renderPrompt("system-gate", {});
    const code = renderPrompt("system-code", slots);

    const usages: Usage[] = [];
    const total = (): Usage => addUsage(usages[0], usages.slice(1));
    const stage = async <S extends z.ZodTypeAny>(spec: StageSpec<S>): Promise<z.infer<S>> => {
      const result = await runStage(ctx, spec);
      usages.push(result.usage);
      return result.object;
    };

    /**
     * A build with no goof: the files it got to, and the sentences the last run could not satisfy —
     * unless it is stuck, where the cause is a test no bundle could satisfy and pointing the
     * streamer at a sentence sends them chasing a defect that survives the reword.
     */
    const failed = (files: BundleFiles, problems: Problem[], stuck = false): BuildResult => ({
      outcome: "failed",
      files,
      scenarios,
      problems,
      stuck,
      failingScenarios: stuck ? [] : failingScenarioNames(problems, scenarios),
      usage: total(),
    });

    let scenarios: Scenario[] = [];
    if (submitted === undefined) {
      if (override === true) {
        emit({ kind: "stage", stage: "triage", status: "skipped" });
      } else {
        const answer = await stage({
          name: "triage",
          system: gate,
          prompt: renderPrompt("triage", { ...slots, description }),
          schema: triageSchema,
          caps: CAPS.triage,
        });
        const report = triageReport(normalizeTriage(answer));
        if (report !== undefined) return { outcome: "blocked", report };
      }
      const drafted = await stage({
        name: "scenarios",
        system: gate,
        prompt: renderPrompt("scenarios", { ...slots, description }),
        schema: scenariosSchema,
        caps: CAPS.scenarios,
      });
      // An empty draft is a failure rather than a screen: a screen with nothing on it looks like a
      // screen that works, and a fabricated sentence is a lie the streamer would approve.
      scenarios = normalizeScenarios(drafted.scenarios);
      if (scenarios.length === 0) return failed({}, [NOTHING_TO_BUILD]);
      return { outcome: "scenarios", scenarios };
    }

    scenarios = submitted.map(({ text, outward }) => ({ text, outward }));
    // Only what the streamer wrote or changed is re-judged: an untouched sentence came from a
    // description that has already been through the gate.
    const changed = submitted.flatMap((scenario, index) => (scenario.edited ? [index] : []));
    if (changed.length === 0) {
      emit({ kind: "stage", stage: "triage-scenarios", status: "skipped" });
    } else {
      const answer = await stage({
        name: "triage-scenarios",
        system: gate,
        prompt: renderPrompt("triage-scenarios", {
          ...slots,
          description,
          scenarios: formatScenarios(scenarios, changed),
        }),
        schema: scenarioTriageSchema,
        caps: CAPS["triage-scenarios"],
      });
      const judged = normalizeScenarioTriage(answer, scenarios, changed);
      if (judged.refusal !== undefined) {
        return { outcome: "blocked", report: { outcome: "will_not_build", reason: judged.refusal, overridable: false } };
      }
      scenarios = scenarios.map((scenario, index) => ({
        ...scenario,
        outward: judged.reclassified.get(index) ?? scenario.outward,
      }));
      if (judged.problems.length > 0) return { outcome: "scenarios", scenarios, problems: judged.problems };
    }
    if (scenarios.length === 0) return failed({}, [NOTHING_TO_BUILD]);

    /**
     * What is wrong with a written `logic.test.ts`: what the compiler says about it, and the
     * approved sentences with no case named after them.
     */
    const defects = (raw: string): { problems: Problem[]; missing: Problem[] } => {
      const tests = stripFence(raw);
      return {
        problems: typecheckTestsFile(tests, platforms),
        missing: missingScenarioCases(tests, scenarios).map((scenario) => ({
          file: BUNDLE_TEST,
          line: 0,
          message: `No case is named after this approved sentence: "${scenario.text}"`,
        })),
      };
    };

    const written = await stage({
      name: "tests",
      system: code,
      prompt: renderPrompt("tests", { ...slots, description, scenarios: formatScenarios(scenarios) }),
      schema: testsSchema,
      caps: CAPS.tests,
      after: ({ tests }) => {
        const { problems, missing } = defects(tests);
        if (problems.length + missing.length === 0) return "";
        return renderPrompt("tests-fix", {
          ...slots,
          problems: formatProblemList(problems),
          missing: formatProblemList(missing),
        });
      },
    });
    const tests = stripFence(written.tests);
    // What the second ask did not fix is reported and carried into the bundle as it stands: the
    // checks and the repair round see that same file, and this call is not the one to give up on it.
    const stillWrong = defects(tests);
    const reported = [...stillWrong.problems, ...stillWrong.missing];
    if (reported.length > 0) emit({ kind: "problems", source: "checks", problems: reported });

    const answer = await stage({
      name: "bundle",
      system: code,
      prompt: renderPrompt("bundle", { ...slots, description, scenarios: formatScenarios(scenarios), tests }),
      schema: bundleSchema,
      caps: CAPS.bundle,
    });
    const files = bundleAnswerToFiles(answer, tests);
    const meta = { name: answer.name, summary: answer.summary, caveats: normalizeCaveats(answer.caveats) };

    let problems = check(files, { scenarios, platforms });
    if (problems.length > 0) {
      emit({ kind: "problems", source: "checks", problems });
    } else {
      // Only once the static checks pass: a bundle that does not typecheck cannot be run, and "your
      // tests did not run" in front of the type error that stopped them is noise.
      problems = await deps.runTests(files, signal);
      if (problems.length > 0) emit({ kind: "problems", source: "tests", problems });
    }
    if (problems.length === 0) return { outcome: "built", files, ...meta, scenarios, usage: total() };

    const session = open({ files, description, platforms, scenarios, testsEditable: false, signal, emit });
    const turn = await session.say(
      renderPrompt("repair", {
        ...slots,
        description,
        scenarios: formatScenarios(scenarios),
        problems: formatProblemList(problems),
        files: formatFiles(files),
        tests,
      })
    );
    // A repair turn that comes back refused has nothing to build from, and the reason is the problem.
    if (turn.outcome === "refused") return failed(files, [{ file: "", line: 0, message: turn.reason }]);
    usages.push(turn.usage);
    if (turn.outcome === "ok") return { outcome: "built", files: turn.files, ...meta, scenarios, usage: total() };
    return failed(turn.files, turn.problems, turn.stuck);
  };
}

export function createChangelog(deps: HarnessDeps): Harness["changelog"] {
  return async ({ scenarios, feedback, reply, signal, emit }) => {
    const { object, usage } = await runStage(
      { model: deps.model, emit, signal },
      {
        name: "changelog",
        // The gate's voice rather than the builder's: three plain sentences, and none of the
        // contract surface the code stages pay for on every call.
        system: renderPrompt("system-gate", {}),
        prompt: renderPrompt("changelog", { feedback, reply, scenarios: formatScenarios(scenarios) }),
        schema: changelogSchema,
        caps: CAPS.changelog,
      }
    );
    return { lines: normalizeChangelog(object.lines), usage };
  };
}
