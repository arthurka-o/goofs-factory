import {
  buildSystemPrompt,
  buildGenerationPrompt,
} from "@goofs/codegen";
import { loadWorkedExample } from "../src/goof/example";
import { env } from "../src/env";

const desc = "Every 10 messages in chat one is picked randomly and played on stream.";
const scenarios = [
  "Every 10 chat messages, one is picked at random from that batch and the goof reads it out loud on stream, with the viewer's name and the message itself appearing on the overlay while it's spoken.",
  "A counter on the overlay ticks up live with each new chat message and resets to zero each time a pick happens, so viewers can see the next one coming.",
  "Before chat has produced 10 messages, no one has been picked yet and the overlay just shows the count starting from zero.",
  "If one chatter sends several messages in a row, each one of them is in the running, so the same viewer can be picked more than once in a single batch.",
  "The running count and the history of every pick so far are both still there after a restart.",
  "The goof also posts a line in the streamer's chat naming the viewer and the message that was just played, so anyone catching it on mute or late can still see what got picked.",
];

const fs = await import("node:fs/promises");
const tests = await fs.readFile(
  "/var/home/arthur/dev/goofs-factory/apps/runtime/measurements/2026-09-20-pre-v2-benchmark/runs/v2-first-shot/chat-as-single-agent/round-1/logic.test.ts",
  "utf8",
);

const example = await loadWorkedExample(env.goofsDir, "spotlight");

const system = buildSystemPrompt(example, ["twitch"], "bundleFirst");
const user = buildGenerationPrompt(
  desc,
  scenarios.map((text) => ({ text, outward: false })),
  tests,
);

console.log("===== SYSTEM PROMPT =====");
console.log(system);
console.log();
console.log("===== USER TURN =====");
console.log(user);
