/**
 * Unit G. One chat turn over a working copy: the gate, the tool loop, and the follow-up rounds a
 * failed verification buys.
 *
 * A session starts cold — the files, the approved sentences and the visible chat as plain text —
 * so nothing here keeps a model's message history between turns. Within a turn the rounds do share
 * one conversation, because a follow-up has to see what the round before it changed.
 */
import type { ModelMessage } from "ai";
import { BUNDLE_TEST } from "@goofs/goof-sdk";
import type { ChatTurn } from "@goofs/types";
import type { Harness, HarnessDeps, TurnResult } from "./api";
import { CAPS, MAX_FOLLOW_UPS } from "./caps";
import { createCheck } from "./checks";
import { addUsage, type BundleFiles, type Problem, type Scenario, type Usage } from "./ports";
import { failingScenarioNames, rewrittenCases } from "./problems";
import {
  formatExample,
  formatProblemList,
  formatScenarios,
  formatSessionStart,
  renderPrompt,
} from "./prompts";
import { missingScenarioCases, normalizeScenarioTriage, scenarioTriageSchema } from "./schemas";
import { deriveSurface } from "./surface";
import { runStage, type StageContext, type StageResult, type StageSpec } from "./stage";
import { createWorkspace } from "./tools";

/** The one stage a session runs, as a parameter so a test can script the gate without a model. */
export type Gate = (
  ctx: StageContext,
  spec: StageSpec<typeof scenarioTriageSchema>
) => Promise<StageResult<typeof scenarioTriageSchema>>;

/**
 * Same problems, same order. Rounds are deterministic enough (fixed test order, fixed validation
 * order) that no progress reproduces the list exactly, while a reshuffled list is progress of a
 * kind and deserves another round.
 */
function sameProblems(a: Problem[], b: Problem[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (problem, i) =>
        problem.file === b[i].file && problem.line === b[i].line && problem.message === b[i].message
    )
  );
}

/** What a turn says when its tool loop hit a ceiling rather than the model choosing to stop. */
const CUT_OFF = "I ran out of room to work before I finished, so that answer is cut short.";

export function createSession(deps: HarnessDeps, gate: Gate = runStage): Harness["open"] {
  return ({ description, platforms, scenarios, history, testsEditable, override, signal, emit, files: input }) => {
    const files: BundleFiles = { ...input };
    const check = createCheck();
    const surface = deriveSurface(platforms);
    const system = [
      renderPrompt("system-code", {
        platforms: surface.platforms,
        surface: surface.surface,
        example: formatExample(deps.example),
      }),
      renderPrompt("patch", { testing_surface: surface.testing_surface }),
    ].join("\n\n");
    const visible: ChatTurn[] = [...(history ?? [])];
    let approved = scenarios;
    let turns = 0;
    /**
     * A turn that may not edit `logic.test.ts` is the harness repairing its own build: the text is
     * the rendered repair prompt, not something a person typed. So it is not gated, it is not a new
     * sentence, it writes nothing to the visible chat, and it is the whole first message — the
     * session does not add the files and sentences it already carries.
     */
    const repair = !testsEditable;

    /**
     * The static checks, then the bundle's own tests once it checks out, then — for a turn allowed
     * to edit `logic.test.ts` — the guard on what it did to the cases. The guard is about the
     * sentences approved before this turn: the new one is not approved until the turn lands.
     */
    async function verify(judged: Scenario[], originalTests: string): Promise<Problem[]> {
      const problems = check(files, { scenarios: judged, platforms });
      if (problems.length > 0) {
        emit({ kind: "problems", source: "checks", problems });
      } else {
        // Only once the checks pass: a bundle that does not typecheck cannot be compiled, and
        // "your tests did not run" in front of the type error that stopped them is noise.
        const failed = await deps.runTests(files, signal);
        if (failed.length > 0) emit({ kind: "problems", source: "tests", problems: failed });
        problems.push(...failed);
      }
      if (!testsEditable) return problems;

      const tests = files[BUNDLE_TEST] ?? "";
      const guard: Problem[] = [
        ...missingScenarioCases(tests, approved).map((scenario) => ({
          file: BUNDLE_TEST,
          line: 0,
          message: `No case named "${scenario.text}". Every approved sentence has one, named with the sentence exactly.`,
        })),
        ...rewrittenCases(originalTests, tests, approved).map((name) => ({
          file: BUNDLE_TEST,
          line: 0,
          message:
            `The case for "${name}" was rewritten. That sentence did not change, so its case has to` +
            ` come back exactly as it was — change the code instead.`,
        })),
      ];
      if (guard.length > 0) emit({ kind: "problems", source: "checks", problems: guard });
      return [...problems, ...guard];
    }

    return {
      files: () => files,

      async say(text: string): Promise<TurnResult> {
        const messages: ModelMessage[] = visible.map((turn): ModelMessage => ({
          role: turn.role === "streamer" ? "user" : "assistant",
          content: turn.text,
        }));
        let judged: Scenario[];

        if (repair) {
          judged = approved;
          messages.push({ role: "user", content: text });
        } else {
          emit({ kind: "message", role: "streamer", text });
          // On screen whatever comes of it: a refusal leaves the message there with no reply under it.
          visible.push({ role: "streamer", text, at: Date.now() });

          // The message is the new sentence, and the only one the gate is asked to judge.
          judged = [...approved, { text, outward: false }];
          const index = judged.length - 1;
          const { object, usage } = await gate(
            { model: deps.model, emit, signal },
            {
              name: "triage-scenarios",
              system: renderPrompt("system-gate", {}),
              prompt: renderPrompt("triage-scenarios", {
                platforms: surface.platforms,
                capabilities: surface.capabilities,
                controls: surface.controls,
                description,
                scenarios: formatScenarios(judged, [index]),
              }),
              schema: scenarioTriageSchema,
              caps: CAPS["triage-scenarios"],
            }
          );
          const verdict = normalizeScenarioTriage(object, judged, [index]);
          // "Do it anyway" answers a refusal and nothing else, so the gate still runs: what it says
          // about the sentence beyond refusing it — whether it posts as the streamer — is the
          // licence `chat:send` is checked against, and a turn that never learned that could not
          // declare the capability the streamer just insisted on.
          if (override !== true) {
            if (verdict.refusal !== undefined) {
              return { outcome: "refused", reason: verdict.refusal, overridable: false, usage };
            }
            const refused = verdict.problems[0];
            if (refused !== undefined) {
              return {
                outcome: "refused",
                reason: refused.reason,
                overridable: true,
                ...(refused.missing !== undefined ? { missing: refused.missing } : {}),
                usage,
              };
            }
          }
          judged[index].outward = verdict.reclassified.get(index) === true;
          messages.push({
            role: "user",
            content: formatSessionStart({ description, scenarios: judged, files, message: text }),
          });
        }

        const turn = ++turns;
        emit({ kind: "turn", turn, status: "started" });
        try {
          const workspace = createWorkspace({
            files,
            check,
            runTests: deps.runTests,
            scenarios: judged,
            platforms,
            testsEditable,
            signal,
          });
          // From the start of the turn, not of the round: a follow-up must not launder a rewrite by
          // comparing the file against what the round before it left there.
          const originalTests = files[BUNDLE_TEST] ?? "";
          const usages: Usage[] = [];
          let problems: Problem[] = [];
          let previous: Problem[] = [];
          let stuck = false;
          let reply = "";
          let cutOff = false;

          for (let round = 0; round <= MAX_FOLLOW_UPS; round++) {
            const chat = await deps.model.chat({
              system,
              messages,
              tools: workspace.tools,
              caps: CAPS.patch,
              signal,
              emit,
              turn,
            });
            messages.push(...chat.messages);
            usages.push(chat.usage);
            reply = chat.text;
            // A loop that ended on a ceiling rather than on the model: what it wrote is verified
            // like anything else, but it never got to finish saying what it did.
            cutOff = chat.stopped !== "model";
            problems = await verify(judged, originalTests);
            // A test run that was stopped answers with a problem, and asking again would only
            // spend on a signal that is already dead.
            if (signal.aborted) throw new Error("The run was stopped.");
            if (problems.length === 0) break;
            // Identical problems twice running: nothing the model is allowed to change moved the
            // outcome, so the cause is an assertion no bundle could satisfy and asking again buys the
            // same answer.
            if (sameProblems(previous, problems)) {
              stuck = true;
              break;
            }
            if (round === MAX_FOLLOW_UPS) break;
            previous = problems;
            messages.push({ role: "user", content: `These problems remain:\n\n${formatProblemList(problems)}` });
          }

          const usage = addUsage(usages[0], usages.slice(1));
          if (cutOff) reply = reply.trim() === "" ? CUT_OFF : `${reply.trim()}\n\n${CUT_OFF}`;
          // A repair turn is not a conversation: the streamer said nothing and is shown nothing.
          if (!repair) {
            emit({ kind: "message", role: "model", text: reply });
            visible.push({ role: "model", text: reply, at: Date.now() });
          }
          if (problems.length > 0) {
            emit({ kind: "turn", turn, status: "failed", usage });
            return {
              outcome: "failed",
              files,
              problems,
              stuck,
              // A stuck turn names no sentence: the defect survives any rewording of it.
              failingScenarios: stuck ? [] : failingScenarioNames(problems, judged),
              reply,
              usage,
            };
          }
          // Only a turn that landed approves the message: an answer, and a turn that gave up, leave
          // the sentences as they were.
          const changed = workspace.changed;
          if (changed) approved = judged;
          emit({ kind: "turn", turn, status: "ok", usage });
          return { outcome: "ok", changed, files, scenarios: approved, reply, usage };
        } catch (err) {
          // A turn that never finished still closes its row: an open one reads as a run in flight,
          // and a cancelled run is not a failed one.
          emit({ kind: "turn", turn, status: signal.aborted ? "cancelled" : "failed" });
          throw err;
        }
      },
    };
  };
}
