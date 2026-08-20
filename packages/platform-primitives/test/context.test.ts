import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatSource, GoofCapability, LogLevel } from "@goofs/goof-sdk";
import type { TtsProvider, TtsRegistry } from "@goofs/tts";
import { createFixtureProvider, type LlmProvider } from "@goofs/llm";
import { createGoofContext, type GoofContextDeps, type MeteredUsage } from "../src/context";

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

const ttsRegistry: TtsRegistry = {
  default: ttsProvider,
  available: [ttsProvider],
  get: () => ttsProvider,
};

/**
 * A provider whose `generateText` a test controls. Replaces the old `complete?` dep, which
 * was a seam that only tests could reach — with the provider injected like every other
 * capability, a stub is just another implementation of the same interface the runtime uses.
 */
function stubLlm(generateText: LlmProvider["generateText"]): LlmProvider {
  return {
    name: "stub",
    real: false,
    model: "test-model",
    generateText,
    generateObject: async () => {
      throw new Error("generateObject is not exercised through GoofContext");
    },
  };
}

function build(
  capabilities?: GoofCapability[],
  overrides: Partial<GoofContextDeps<Record<string, unknown>>> = {}
) {
  const logs: { level: LogLevel; message: string }[] = [];
  const metered: MeteredUsage[] = [];
  const handle = createGoofContext<Record<string, unknown>>({
    chat,
    capabilities,
    initialState: {},
    controlValues: {},
    restoredPool: {},
    ttsRegistry,
    voiceBindings: () => ({}),
    storeAudio: async () => "test://audio",
    estimateSpeechDurationMs: () => 0,
    llm: stubLlm(async () => ({
      text: "",
      usage: { provider: "anthropic", model: "test-model", inputTokens: 0, outputTokens: 0 },
    })),
    onStateChange: () => {},
    onControlsChange: () => {},
    onControlValuesChange: () => {},
    onPoolChange: () => {},
    onSpeech: () => {},
    onLog: (level, message) => logs.push({ level, message }),
    onMetered: (usage) => metered.push(usage),
    ...overrides,
  });
  const undeclared = () => logs.filter((l) => l.message.includes("without declaring"));
  return { ...handle, logs, metered, undeclared };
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
    ttsRegistry,
    voiceBindings: () => ({}),
    storeAudio: async () => "test://audio",
    estimateSpeechDurationMs: () => 0,
    llm: stubLlm(async () => ({
      text: "",
      usage: { provider: "anthropic", model: "test-model", inputTokens: 0, outputTokens: 0 },
    })),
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

/**
 * `controls.set` is the goof writing a valued control's value. It exists because a control can
 * *edit* something the goof also changes by other means — bingo's board is editable as text and
 * shuffleable — and without it the field keeps showing what was last typed while the goof's own
 * state has moved on.
 */
test("a goof can write a valued control's value, and it persists like a press", () => {
  const changes: Record<string, unknown>[] = [];
  const handle = createGoofContext<Record<string, unknown>>({
    chat,
    initialState: {},
    controlValues: {},
    restoredPool: {},
    ttsRegistry,
    llm: createFixtureProvider(),
    voiceBindings: () => ({}),
    onStateChange: () => {},
    onControlsChange: () => {},
    onControlValuesChange: (values) => changes.push(values),
    onPoolChange: () => {},
    onSpeech: () => {},
    onLog: () => {},
  });

  handle.context.controls.declare([{ id: "notes", kind: "text", label: "Notes" }]);
  handle.context.controls.set("notes", "written by the goof");

  assert.equal(handle.context.controls.value("notes"), "written by the goof");
  assert.deepEqual(changes.at(-1), { notes: "written by the goof" });
  assert.deepEqual(handle.currentControlValues(), { notes: "written by the goof" });

  handle.dispose();
});

test("setting a control does not invoke its handler", () => {
  const handle = createGoofContext<Record<string, unknown>>({
    chat,
    initialState: {},
    controlValues: {},
    restoredPool: {},
    ttsRegistry,
    llm: createFixtureProvider(),
    voiceBindings: () => ({}),
    onStateChange: () => {},
    onControlsChange: () => {},
    onControlValuesChange: () => {},
    onPoolChange: () => {},
    onSpeech: () => {},
    onLog: () => {},
  });

  // A handler that normalizes its own control is the ordinary shape — bingo's textarea does
  // exactly this — so dispatching on `set` would recurse forever.
  let calls = 0;
  handle.context.controls.declare([{ id: "notes", kind: "text", label: "Notes" }]);
  handle.context.controls.on("notes", () => {
    calls++;
    handle.context.controls.set("notes", "normalized");
  });

  handle.dispatchControl("notes", "raw");

  assert.equal(calls, 1);
  assert.equal(handle.context.controls.value("notes"), "normalized");

  handle.dispose();
});

/* --------------------------------------------------------------------------------------- */
/* Metering                                                                                  */
/* --------------------------------------------------------------------------------------- */

/**
 * Attribution is what makes a usage row priceable, and the vendor is the load-bearing half:
 * the same character count costs differently per provider, and switching provider here is a
 * config rebind by design — so a metered call that did not say who served it would misprice
 * silently the first time a streamer changed vendor.
 */
test("a spoken line is metered with the vendor that served it and the billed characters", async () => {
  const goof = build(["tts"]);

  await goof.context.tts.speak("twelve chars", { as: "narrator", voice: "narrator" });

  assert.equal(goof.metered.length, 1);
  assert.deepEqual(goof.metered[0], {
    kind: "tts",
    provider: "fake",
    // The provider's own default, *not* undefined. An unbound alias is a config gap and the
    // provider falls back — but the vendor still billed a specific voice, and vendors do not
    // price their voice tiers alike, so a row that said "the default" could not be priced.
    model: "default",
    voiceAlias: "narrator",
    characters: 12,
  });

  goof.dispose();
});

test("the metered voice is the one actually resolved, not the alias the goof named", async () => {
  const goof = build(["tts"], { voiceBindings: () => ({ narrator: { provider: "fake", voiceId: "provider-voice-7" } }) });

  await goof.context.tts.speak("hi", { as: "narrator", voice: "narrator" });

  assert.equal(goof.metered[0].model, "provider-voice-7");
  assert.equal(goof.metered[0].voiceAlias, "narrator");

  goof.dispose();
});

/**
 * The regression this pair exists for. Metering used to happen *before* the call and record
 * `prompt.length` — which charged for calls that never happened, and charged them in a unit
 * nobody bills on: prompt characters miss the system message entirely and are blind to the
 * completion, which is the expensive half.
 */
test("an LLM call is metered from what the vendor reported, not from the prompt", async () => {
  const goof = build(["llm"], {
    llm: stubLlm(async () => ({
      text: "an answer",
      usage: {
        provider: "anthropic",
        model: "claude-sonnet-5",
        inputTokens: 41,
        outputTokens: 7,
      },
    })),
  });

  const answer = await goof.context.llm.complete("a prompt far longer than 41 characters, in fact");

  assert.equal(answer, "an answer", "the goof still gets a plain string; usage is ours");
  assert.deepEqual(goof.metered, [
    {
      kind: "llm",
      provider: "anthropic",
      model: "claude-sonnet-5",
      inputTokens: 41,
      outputTokens: 7,
    },
  ]);

  goof.dispose();
});

test("an LLM call that fails is not metered", async () => {
  const goof = build(["llm"], {
    llm: stubLlm(async () => {
      throw new Error("vendor down");
    }),
  });

  await assert.rejects(() => goof.context.llm.complete("a prompt"), /vendor down/);
  assert.deepEqual(goof.metered, [], "a call that never happened must not be billed");

  goof.dispose();
});

test("an unbound alias still meters the concrete voice the vendor billed for", async () => {
  const goof = build(["tts"], { voiceBindings: () => ({}) });

  await goof.context.tts.speak("unbound", { as: "narrator", voice: "nobody-bound-this" });

  assert.equal(
    goof.metered[0].model,
    ttsProvider.defaultVoiceId,
    "the platform resolved nothing, but the provider charged for something"
  );

  goof.dispose();
});
