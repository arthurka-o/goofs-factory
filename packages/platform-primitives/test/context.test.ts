import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  ChatSource,
  ControlValue,
  GoofCapability,
  LogLevel,
} from "@goofs/goof-sdk";
import type { TtsProvider, TtsRegistry } from "@goofs/tts";
import { createFixtureProvider, type LlmProvider } from "@goofs/llm";
import { SimulatedTwitchSource } from "@goofs/twitch";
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
function stubLlm(
  generateText: LlmProvider["generateText"],
  generateObject?: LlmProvider["generateObject"]
): LlmProvider {
  return {
    name: "stub",
    real: false,
    model: "test-model",
    generateText,
    generateObject:
      generateObject ??
      (async () => {
        throw new Error("this test did not expect a structured call");
      }),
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
    onAudio: () => {},
    onAudioStop: () => {},
    onLog: (level, message) => logs.push({ level, message }),
    onMetered: (usage) => metered.push(usage),
    ...overrides,
  });
  const undeclared = () => logs.filter((l) => l.message.includes("without declaring"));
  return { ...handle, logs, metered, undeclared };
}

test("declared capabilities are used without complaint", async () => {
  const goof = build(["chat:read", "chat:send", "tts"]);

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

/**
 * The reason the `chat` capability was split. Reading chat and posting to it under the
 * streamer's own account are different acts, and a goof that declared only the first used to be
 * able to do the second in silence — which is how a real streamer first found out a goof was
 * announcing picks in their channel for them.
 */
test("reading chat does not imply permission to post as the streamer", async () => {
  const goof = build(["chat:read"]);

  goof.context.chat.onMessage(() => {});
  assert.deepEqual(goof.undeclared(), [], "reading was declared");

  await goof.context.chat.send("posted in the streamer's name");

  const warnings = goof.undeclared();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].message, /"chat:send"/);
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
    goof.undeclared().map((l) => l.message.match(/"([\w:]+)"/)?.[1]).sort(),
    ["chat:read", "chat:send", "llm", "pool", "tts"]
  );
  goof.dispose();
});

/**
 * The warning is not a gate. Withholding undeclared capabilities is deliberately deferred, so
 * the call must still do exactly what it did before — a goof that gets this wrong mid-stream
 * should log, not break.
 */
test("warning does not withhold the capability", async () => {
  const spoken: string[] = [];
  const goof = build([], { onSpeech: (speech) => spoken.push(speech.text) });

  await goof.context.tts.speak("this still gets spoken");
  await new Promise((r) => setTimeout(r, 50));

  assert.equal(goof.undeclared().length, 1, "it did warn");
  assert.deepEqual(spoken, ["this still gets spoken"], "and it spoke anyway");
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
  const goof = build(undefined, {
    llm: createFixtureProvider(),
    onControlValuesChange: (values) => changes.push(values),
  });

  goof.context.controls.declare([{ id: "notes", kind: "text", label: "Notes" }]);
  goof.context.controls.set("notes", "written by the goof");

  assert.equal(goof.context.controls.value("notes"), "written by the goof");
  assert.deepEqual(changes.at(-1), { notes: "written by the goof" });
  assert.deepEqual(goof.currentControlValues(), { notes: "written by the goof" });

  goof.dispose();
});

test("setting a control does not invoke its handler", () => {
  const goof = build(undefined, { llm: createFixtureProvider() });

  // A handler that normalizes its own control is the ordinary shape — bingo's textarea does
  // exactly this — so dispatching on `set` would recurse forever.
  let calls = 0;
  goof.context.controls.declare([{ id: "notes", kind: "text", label: "Notes" }]);
  goof.context.controls.on("notes", () => {
    calls++;
    goof.context.controls.set("notes", "normalized");
  });

  goof.dispatchControl("notes", "raw");

  assert.equal(calls, 1);
  assert.equal(goof.context.controls.value("notes"), "normalized");

  goof.dispose();
});

/* --------------------------------------------------------------------------------------- */
/* Polled controls                                                                           */
/* --------------------------------------------------------------------------------------- */

/**
 * A control the goof reads on demand reports its dispatch as handled.
 *
 * Found by Arthur using it: the fullscreen-picture goof's `fadeSeconds` is read inside the
 * `show` handler — the next show uses the streamer's latest setting, so reacting at change
 * time would fire the wrong thing — and the panel raised a red *"Nothing is listening for
 * 'fadeSeconds'."* on a control whose value had persisted correctly the whole time.
 *
 * `dispatch` answering "did a function run" rather than "did this accomplish anything" is the
 * bug. It is decided here rather than in the runtime's `GoofInstance` because `test.press`
 * returns whatever this returns, so a generated test asserting `test.assert(handled, ...)` on
 * a pulled control would otherwise be told a working control is dead.
 */

test("a polled control persists its value and reports the dispatch as handled", () => {
  const goof = build();

  // No handler registered for `fadeSeconds` at all — that is the whole shape of a pulled
  // control, and the panel used to call it a dead control.
  goof.context.controls.declare([
    { id: "fadeSeconds", kind: "number", label: "Fade", defaultValue: 3, polled: true },
  ]);

  assert.equal(goof.dispatchControl("fadeSeconds", 2), true, "a pulled control is not a no-op");
  assert.equal(goof.context.controls.value("fadeSeconds"), 2, "and the value is persisted");

  goof.dispose();
});

test("a subscribed-but-silent control is still a reported no-op", () => {
  const goof = build();

  // The signal that catches a dead control must survive the polled exemption, or adding the
  // flag silences the one warning worth keeping. Same declaration as above, no `polled`.
  goof.context.controls.declare([
    { id: "fadeSeconds", kind: "number", label: "Fade", defaultValue: 3 },
  ]);

  assert.equal(goof.dispatchControl("fadeSeconds", 2), false, "no handler and no polled flag");
  assert.equal(
    goof.context.controls.value("fadeSeconds"),
    2,
    "the value still persists — a no-op means nothing listened, not that nothing was stored"
  );

  // Adding the handler flips the same dispatch to handled with no other change.
  goof.context.controls.on("fadeSeconds", () => {});
  assert.equal(goof.dispatchControl("fadeSeconds", 4), true);

  goof.dispose();
});

test("a polled control may also be subscribed, and the handler still runs", () => {
  const goof = build();

  // Not exclusive, and worth pinning: `polled` claims the dispatch was *not wasted*, not that
  // the control must be ignored at change time.
  let seen: ControlValue = null;
  goof.context.controls.declare([
    { id: "threshold", kind: "number", label: "Threshold", polled: true },
  ]);
  goof.context.controls.on("threshold", (value) => {
    seen = value;
  });

  assert.equal(goof.dispatchControl("threshold", 1200), true);
  assert.equal(seen, 1200, "the handler still fired");
  assert.equal(goof.context.controls.value("threshold"), 1200);

  goof.dispose();
});

test("a control nobody declared is not excused", () => {
  const goof = build();

  // Only a declared descriptor can carry `polled`. An undeclared id is the stale-panel case,
  // which is what the warning was written for in the first place.
  goof.context.controls.declare([
    { id: "fadeSeconds", kind: "number", label: "Fade", polled: true },
  ]);
  assert.equal(goof.dispatchControl("gone", 1), false);

  goof.dispose();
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

/* --------------------------------------------------------------------------------------- */
/* LLM options                                                                              */
/* --------------------------------------------------------------------------------------- */

/**
 * The controls a goof sets on a call have to reach the vendor. They used to reach it on one path
 * and not the other, which is the kind of half-wiring that reads as "the model ignored me" rather
 * than as a bug: a goof asking for a short structured answer got the vendor's default ceiling,
 * and a truncated structured answer is unparseable JSON, not a short one.
 */
test("the ceiling and the temperature a goof asks for reach the vendor, on both paths", async () => {
  const ceilings: (number | undefined)[] = [];
  const temperatures: (number | undefined)[] = [];
  const goof = build(["llm"], {
    llm: stubLlm(
      async (opts) => {
        ceilings.push(opts.maxOutputTokens);
        temperatures.push(opts.temperature);
        return {
          text: "an answer",
          usage: { provider: "anthropic", model: "test-model", inputTokens: 1, outputTokens: 1 },
        };
      },
      async (opts) => {
        ceilings.push(opts.maxOutputTokens);
        temperatures.push(opts.temperature);
        return {
          object: opts.schema.parse({ line: "a line" }),
          usage: { provider: "anthropic", model: "test-model", inputTokens: 1, outputTokens: 1 },
        };
      }
    ),
  });

  await goof.context.llm.complete("a prompt", { maxOutputTokens: 512, temperature: 0.2 });
  await goof.context.llm.generateObject(
    "a prompt",
    { line: "string" },
    { maxOutputTokens: 256, temperature: 0.2 }
  );

  assert.deepEqual(ceilings, [512, 256], "the structured path dropped the ceiling it was handed");
  assert.deepEqual(temperatures, [0.2, 0.2], "the temperature reached neither path");

  goof.dispose();
});

/**
 * "The goof asked for nothing" and "the goof asked for `undefined`" are different requests, and
 * only the first one leaves the vendor's own default in charge. The field is therefore absent
 * rather than present-and-empty, the same distinction the usage column keeps.
 */
test("a temperature nobody asked for is absent, not an explicit undefined", async () => {
  const sent: object[] = [];
  const goof = build(["llm"], {
    llm: stubLlm(
      async (opts) => {
        sent.push(opts);
        return {
          text: "an answer",
          usage: { provider: "anthropic", model: "test-model", inputTokens: 1, outputTokens: 1 },
        };
      },
      async (opts) => {
        sent.push(opts);
        return {
          object: opts.schema.parse({ line: "a line" }),
          usage: { provider: "anthropic", model: "test-model", inputTokens: 1, outputTokens: 1 },
        };
      }
    ),
  });

  await goof.context.llm.complete("a prompt");
  await goof.context.llm.generateObject("a prompt", { line: "string" });

  assert.equal(sent.length, 2);
  for (const options of sent) {
    assert.equal("temperature" in options, false, "the vendor's default is the answer to a control nobody set");
  }

  goof.dispose();
});

/* --------------------------------------------------------------------------------------- */
/* Structured output                                                                         */
/* --------------------------------------------------------------------------------------- */

test("a structured call returns the declared shape, and is metered like any other", async () => {
  const prompts: string[] = [];
  const goof = build(["llm"], {
    llm: stubLlm(
      async () => ({
        text: "",
        usage: { provider: "anthropic", model: "test-model", inputTokens: 0, outputTokens: 0 },
      }),
      async (opts) => {
        prompts.push(opts.prompt);
        return {
          object: opts.schema.parse({ line: "I roll to disbelieve.", hpDelta: -3 }),
          usage: {
            provider: "anthropic",
            model: "test-model",
            inputTokens: 12,
            outputTokens: 7,
          },
        };
      }
    ),
  });

  const turn = await goof.context.llm.generateObject("What does Noodle do?", {
    line: "string",
    hpDelta: "number",
  });

  assert.equal(turn.line, "I roll to disbelieve.");
  assert.equal(turn.hpDelta, -3);

  // The shape reaches the model in the prompt as well as in the schema, generated from the
  // one descriptor — the drift the hand-written version could not rule out.
  assert.match(prompts[0], /What does Noodle do\?/);
  assert.match(prompts[0], /hpDelta/);

  assert.deepEqual(goof.metered, [
    { kind: "llm", provider: "anthropic", model: "test-model", inputTokens: 12, outputTokens: 7 },
  ]);
  goof.dispose();
});

test("a model answering off-shape is asked exactly once more", async () => {
  let calls = 0;
  const goof = build(["llm"], {
    llm: stubLlm(
      async () => ({
        text: "",
        usage: { provider: "anthropic", model: "test-model", inputTokens: 0, outputTokens: 0 },
      }),
      async (opts) => {
        calls += 1;
        if (calls === 1) throw new Error("no object generated");
        return {
          object: opts.schema.parse({ line: "second time lucky" }),
          usage: { provider: "anthropic", model: "test-model", inputTokens: 1, outputTokens: 1 },
        };
      }
    ),
  });

  const result = await goof.context.llm.generateObject("go", { line: "string" });

  assert.equal(calls, 2);
  assert.equal(result.line, "second time lucky");
  assert.equal(
    goof.logs.filter((l) => l.level === "warn" && /shape/.test(l.message)).length,
    1,
    "the retry is visible in the log rather than silent"
  );
  goof.dispose();
});

test("a second failure throws rather than inventing a value", async () => {
  let calls = 0;
  const goof = build(["llm"], {
    llm: stubLlm(
      async () => ({
        text: "",
        usage: { provider: "anthropic", model: "test-model", inputTokens: 0, outputTokens: 0 },
      }),
      async () => {
        calls += 1;
        throw new Error("no object generated");
      }
    ),
  });

  // A fabricated default is precisely what the hand-rolled `JSON.parse` fallback did, and it
  // is what put raw JSON on stream. Failing is the better answer.
  await assert.rejects(
    () => goof.context.llm.generateObject("go", { line: "string" }),
    /no object generated/
  );
  assert.equal(calls, 2, "two attempts, and no third");
  goof.dispose();
});

test("a malformed descriptor fails before any model is called", async () => {
  let called = false;
  const goof = build(["llm"], {
    llm: stubLlm(
      async () => ({
        text: "",
        usage: { provider: "anthropic", model: "test-model", inputTokens: 0, outputTokens: 0 },
      }),
      async () => {
        called = true;
        throw new Error("should never be reached");
      }
    ),
  });

  await assert.rejects(
    () => goof.context.llm.generateObject("go", { mood: "smg" as "a|b" }),
    /not a field type/
  );
  assert.equal(called, false, "a typo in a descriptor must not cost a call");
  assert.deepEqual(goof.metered, []);
  goof.dispose();
});

/* --------------------------------------------------------------------------------------- */
/* Handler containment                                                                       */
/* --------------------------------------------------------------------------------------- */

/**
 * A goof's callbacks are called *by* the platform, so what escapes one is the platform's
 * problem. An async handler that rejects is the sharp case: nothing installs a process-level
 * `unhandledRejection` handler, so Node exits — one goof's bad turn taking down every goof for
 * every streamer on the box. `llm.generateObject` throwing by contract is what made this
 * urgent, but `llm.complete` could always do it.
 */
test("a control handler that throws is contained and logged", () => {
  const goof = build([]);
  goof.context.controls.on("boom", () => {
    throw new Error("the goof is wrong");
  });

  assert.doesNotThrow(() => goof.dispatchControl("boom", null));
  assert.equal(
    goof.logs.filter((l) => l.level === "error" && /the goof is wrong/.test(l.message)).length,
    1
  );
  goof.dispose();
});

test("an async handler that rejects is contained too", async () => {
  const goof = build([]);
  goof.context.controls.on("boom", async () => {
    throw new Error("rejected later");
  });

  goof.dispatchControl("boom", null);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(
    goof.logs.filter((l) => l.level === "error" && /rejected later/.test(l.message)).length,
    1,
    "an unhandled rejection here would take the runtime process down"
  );
  goof.dispose();
});

test("containment names which handler failed", () => {
  const goof = build([]);
  goof.context.controls.onPrefix("cell:", () => {
    throw new Error("bad cell");
  });

  goof.dispatchControl("cell:7", null);

  const [entry] = goof.logs.filter((l) => l.level === "error");
  assert.match(entry.message, /cell:/);
  assert.match(entry.message, /bad cell/);
  goof.dispose();
});

/**
 * The default configuration, and the reason this primitive is worth more than the block of
 * hand-written parsing it replaces.
 *
 * With no API key the resolved provider is the fixture, and the fixture answers a *schema*
 * rather than a canned line — so a goof's structured path is exercised in rehearsal. The
 * hand-rolled version could not be: `generateText` returns prose, so `JSON.parse` threw on
 * every rehearsed call and only the fallback branch ever ran.
 */
test("the credential-free fixture answers a structured call in shape", async () => {
  const goof = build(["llm"], { llm: createFixtureProvider() });

  const turn = await goof.context.llm.generateObject("What happens next?", {
    line: "string",
    hpDelta: "number",
    mood: "smug|panicked|bored",
    panels: [{ speaker: "string" }],
  });

  assert.equal(typeof turn.line, "string");
  assert.equal(typeof turn.hpDelta, "number");
  assert.ok(["smug", "panicked", "bored"].includes(turn.mood));
  assert.ok(Array.isArray(turn.panels));
  assert.equal(goof.metered.length, 1, "rehearsed generation is still metered");
  goof.dispose();
});

test("a twitch handler that throws is contained and logged, not thrown at the source", () => {
  const source = new SimulatedTwitchSource();
  const goof = build(["twitch:events"], { twitch: source });
  goof.context.twitch.events.onRaid(() => {
    throw new Error("the goof is broken");
  });

  // If the handler were not guarded, this throws out of the source's emit loop and the test
  // fails here rather than on the assertion below.
  source.raid({ viewers: 3 });

  assert.ok(
    goof.logs.some(
      (l) =>
        l.level === "error" &&
        l.message === "The handler for twitch.events.onRaid failed: the goof is broken"
    ),
    `the instance log was ${JSON.stringify(goof.logs)}`
  );
  goof.dispose();
});
