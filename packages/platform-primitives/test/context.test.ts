import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatSource, GoofCapability, LogLevel } from "@goofs/goof-sdk";
import type { TtsProvider } from "@goofs/tts";
import { createGoofContext } from "../src/context";

const chat: ChatSource = {
  onMessage: () => () => {},
  sendMessage: async () => {},
};

const ttsProvider: TtsProvider = {
  name: "fake",
  audible: false,
  defaultVoiceId: "default",
  synthesize: async () => ({ audio: new Uint8Array([1]), contentType: "audio/wav" }),
};

function build(capabilities?: GoofCapability[]) {
  const logs: { level: LogLevel; message: string }[] = [];
  const handle = createGoofContext<Record<string, unknown>>({
    chat,
    capabilities,
    initialState: {},
    controlValues: {},
    restoredPool: {},
    ttsProvider,
    voiceBindings: () => ({}),
    storeAudio: async () => "test://audio",
    estimateSpeechDurationMs: () => 0,
    complete: async () => "",
    onStateChange: () => {},
    onControlsChange: () => {},
    onControlValuesChange: () => {},
    onPoolChange: () => {},
    onSpeech: () => {},
    onLog: (level, message) => logs.push({ level, message }),
  });
  const undeclared = () => logs.filter((l) => l.message.includes("without declaring"));
  return { ...handle, logs, undeclared };
}

test("declared capabilities are used without complaint", async () => {
  const goof = build(["chat", "tts"]);

  goof.context.chat.onMessage(() => {});
  await goof.context.chat.send("hello");
  await goof.context.tts.speak("a line");

  assert.deepEqual(goof.undeclared(), []);
  goof.dispose();
});

test("an undeclared capability warns exactly once, not once per call", async () => {
  const goof = build([]);

  for (let i = 0; i < 5; i++) await goof.context.tts.speak(`line ${i}`);

  const warnings = goof.undeclared();
  assert.equal(warnings.length, 1, "a chatty goof must not be able to spam the panel's log");
  assert.equal(warnings[0].level, "warn");
  assert.match(warnings[0].message, /"tts"/);
  assert.match(warnings[0].message, /capabilities\.ts/);
  goof.dispose();
});

test("each undeclared capability warns on its own", async () => {
  const goof = build([]);

  goof.context.chat.onMessage(() => {});
  await goof.context.chat.send("hello");
  goof.context.pool.create("!play");
  await goof.context.tts.speak("a line");
  await goof.context.llm.complete("a prompt");

  assert.deepEqual(
    goof.undeclared().map((l) => l.message.match(/"(\w+)"/)?.[1]).sort(),
    ["chat", "llm", "pool", "tts"]
  );
  goof.dispose();
});

/**
 * The warning is not a gate. Withholding undeclared capabilities is deliberately deferred, so
 * the call must still do exactly what it did before — a goof that gets this wrong mid-stream
 * should log, not break.
 */
test("warning does not withhold the capability", async () => {
  const goof = build([]);
  const spoken: string[] = [];

  const handle = createGoofContext<Record<string, unknown>>({
    chat,
    capabilities: [],
    initialState: {},
    controlValues: {},
    restoredPool: {},
    ttsProvider,
    voiceBindings: () => ({}),
    storeAudio: async () => "test://audio",
    estimateSpeechDurationMs: () => 0,
    complete: async () => "",
    onStateChange: () => {},
    onControlsChange: () => {},
    onControlValuesChange: () => {},
    onPoolChange: () => {},
    onSpeech: (speech) => spoken.push(speech.text),
    onLog: () => {},
  });

  await handle.context.tts.speak("this still gets spoken");
  await new Promise((r) => setTimeout(r, 50));

  assert.deepEqual(spoken, ["this still gets spoken"]);
  handle.dispose();
  goof.dispose();
});

/**
 * Absent means "assume everything". Keeps the dep optional for callers with no bundle behind
 * them, which would otherwise warn about something they had no way to declare.
 */
test("an absent declaration warns about nothing", async () => {
  const goof = build(undefined);

  await goof.context.tts.speak("a line");
  await goof.context.llm.complete("a prompt");
  goof.context.pool.create("!play");

  assert.deepEqual(goof.undeclared(), []);
  goof.dispose();
});
