import assert from "node:assert/strict";
import { after, afterEach, describe, test } from "node:test";
import {
  createAzureProvider,
  createElevenLabsProvider,
  createFixtureProvider,
  createSilentProvider,
  readTtsProviderName,
  resolveTtsProvider,
  resolveTtsRegistry,
} from "../src/index";

const TTS_ENV = [
  "TTS_PROVIDER",
  "ELEVENLABS_API_KEY",
  "ELEVENLABS_VOICE_ID",
  "ELEVENLABS_MODEL",
  "AZURE_SPEECH_KEY",
  "AZURE_SPEECH_REGION",
  "AZURE_SPEECH_VOICE",
];

const realFetch = globalThis.fetch;

/**
 * Saved and restored rather than deleted, and cleared once before anything runs.
 *
 * Deleting alone would leave every test after the first reading an env this file emptied,
 * which happens to be what these tests want — but only by accident of the first test setting
 * what it reads. A test added at the top that reads ambient env would then pass or fail on
 * whether the developer running it has a real `ELEVENLABS_API_KEY` in their `.env`.
 */
const saved = new Map<string, string | undefined>();
for (const key of TTS_ENV) {
  saved.set(key, process.env[key]);
  delete process.env[key];
}

after(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

afterEach(() => {
  for (const key of TTS_ENV) delete process.env[key];
  globalThis.fetch = realFetch;
});

/** Captures the outbound request instead of making it. */
function captureFetch(body: ArrayBuffer | string = new ArrayBuffer(8), contentType = "audio/mpeg") {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(body, { status: 200, headers: { "content-type": contentType } });
  }) as unknown as typeof fetch;
  return calls;
}

describe("provider selection", () => {
  test("an explicit TTS_PROVIDER wins over inferred credentials", () => {
    process.env.ELEVENLABS_API_KEY = "key";
    process.env.TTS_PROVIDER = "silent";
    assert.equal(readTtsProviderName(), "silent");
  });

  test("the provider is inferred from whichever credentials exist", () => {
    assert.equal(readTtsProviderName(), "silent");

    process.env.AZURE_SPEECH_KEY = "key";
    assert.equal(readTtsProviderName(), "azure");

    // ElevenLabs wins when both are present: it is the documented default for MVP.
    process.env.ELEVENLABS_API_KEY = "key";
    assert.equal(readTtsProviderName(), "elevenlabs");
  });

  test("an unknown provider name fails loudly rather than silently falling back", () => {
    process.env.TTS_PROVIDER = "nonexistent";
    assert.throws(() => readTtsProviderName(), /Unknown TTS_PROVIDER/);
  });

  /**
   * A missing key must not take the runtime down. The streamer loses speech and keeps every
   * goof — losing a live stream over a config gap would be a far worse failure.
   */
  test("a configured provider with no credentials degrades to silence", () => {
    process.env.TTS_PROVIDER = "elevenlabs";
    const provider = resolveTtsProvider();

    assert.equal(provider.name, "silent");
    // The distinction that matters: the operator asked for speech and did not get it. The
    // panel must be able to say so rather than reporting TTS as working — which is why the
    // name the operator asked for is still readable next to the provider that answered.
    assert.equal(readTtsProviderName(), "elevenlabs", "the operator did ask for real speech");
    assert.equal(provider.audible, false, "but nothing will actually be heard");
  });

  test("a resolved provider knows whether it can be heard", () => {
    assert.equal(resolveTtsProvider().audible, false, "silent by default");

    process.env.ELEVENLABS_API_KEY = "key";
    assert.equal(resolveTtsProvider().audible, true);
  });
});

describe("the silent provider", () => {
  test("produces real playable WAV bytes, not an empty buffer", async () => {
    const { audio, contentType } = await createSilentProvider().synthesize({
      text: "hello chat",
    });

    assert.equal(contentType, "audio/wav");
    const header = Buffer.from(audio.subarray(0, 12)).toString("ascii");
    assert.equal(header.slice(0, 4), "RIFF");
    assert.equal(header.slice(8, 12), "WAVE");
    // Length tracks the text, so timing-dependent behaviour matches the real thing.
    assert.ok(audio.length > 44, "must carry sample data, not just a header");
  });
});

describe("the fixture provider", () => {
  test("returns audible speech with no credentials configured", async () => {
    const provider = createFixtureProvider();
    assert.equal(provider.audible, true);

    const { audio, contentType } = await provider.synthesize({ text: "hello chat" });
    assert.equal(contentType, "audio/mpeg");
    // An MP3 frame sync, or an ID3 tag ahead of one. Guards against the fixture being
    // replaced by something the browser cannot decode, which would fail silently in OBS.
    const head = Buffer.from(audio.subarray(0, 3));
    const isMp3 = (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) || head.toString("ascii") === "ID3";
    assert.ok(isMp3, "fixture must be decodable MP3");
    assert.ok(audio.length > 10_000, "must be real speech, not a stub");
  });

  test("is selectable by name, since nothing infers it from credentials", () => {
    process.env.TTS_PROVIDER = "fixture";
    assert.equal(readTtsProviderName(), "fixture");
    assert.equal(resolveTtsProvider().name, "fixture");
    assert.notEqual(readTtsProviderName(), "silent", "the operator asked for a provider that speaks");
  });

  test("ignores the text, which is the whole reason it is not a simulator", async () => {
    const provider = createFixtureProvider();
    const short = await provider.synthesize({ text: "hi" });
    const long = await provider.synthesize({ text: "hi".repeat(500) });
    assert.equal(short.audio.length, long.audio.length);
  });
});

describe("provider request shapes", () => {
  test("ElevenLabs puts the resolved voice in the path", async () => {
    process.env.ELEVENLABS_API_KEY = "secret";
    const calls = captureFetch();

    await createElevenLabsProvider().synthesize({ text: "hi", voiceId: "voice-abc" });

    assert.match(calls[0].url, /text-to-speech\/voice-abc$/);
    assert.equal(
      (calls[0].init.headers as Record<string, string>)["xi-api-key"],
      "secret"
    );
  });

  test("ElevenLabs falls back to its default voice when none is bound", async () => {
    process.env.ELEVENLABS_API_KEY = "secret";
    process.env.ELEVENLABS_VOICE_ID = "configured-default";
    const calls = captureFetch();

    await createElevenLabsProvider().synthesize({ text: "hi" });

    assert.match(calls[0].url, /configured-default$/);
  });

  /**
   * The text being spoken is chat-derived and therefore attacker-controlled. Azure takes
   * SSML, so unescaped interpolation would let a viewer inject markup into the request —
   * the same reason chat text is escaped by construction in a view.
   */
  test("Azure escapes chat-derived text into its SSML body", async () => {
    process.env.AZURE_SPEECH_KEY = "secret";
    process.env.AZURE_SPEECH_REGION = "westeurope";
    const calls = captureFetch();

    await createAzureProvider().synthesize({
      text: `</voice><voice name="evil">pwned`,
      voiceId: "en-GB-SoniaNeural",
    });

    const body = String(calls[0].init.body);
    assert.ok(!body.includes("</voice><voice"), "raw markup must not survive into the SSML");
    assert.ok(body.includes("&lt;/voice&gt;"));
    assert.ok(body.includes('name="en-GB-SoniaNeural"'));
    // Locale is derived from the voice name; Azure rejects SSML whose xml:lang disagrees.
    assert.ok(body.includes('xml:lang="en-GB"'));
  });

  test("the two providers disagree on everything but the interface", async () => {
    process.env.ELEVENLABS_API_KEY = "k";
    process.env.AZURE_SPEECH_KEY = "k";
    process.env.AZURE_SPEECH_REGION = "westeurope";

    const eleven = captureFetch();
    await createElevenLabsProvider().synthesize({ text: "hi", voiceId: "v" });
    const azure = captureFetch();
    await createAzureProvider().synthesize({ text: "hi", voiceId: "en-US-JennyNeural" });

    // Different host, auth header, and body format — which is the point of the interface.
    assert.notEqual(new URL(eleven[0].url).host, new URL(azure[0].url).host);
    assert.ok("xi-api-key" in (eleven[0].init.headers as object));
    assert.ok("Ocp-Apim-Subscription-Key" in (azure[0].init.headers as object));
    assert.match(String(eleven[0].init.body), /^\{/);
    assert.match(String(azure[0].init.body), /^<speak/);
  });
});

/**
 * The registry is what makes "shop cost and quality per vendor" a thing a streamer can
 * actually do rather than a property of the deployment. Every assertion here is about a
 * decision that used to be made once at boot for the whole platform.
 */
describe("the provider registry", () => {
  test("offers every credentialed vendor whose keys are present", () => {
    process.env.ELEVENLABS_API_KEY = "el-key";
    process.env.AZURE_SPEECH_KEY = "az-key";
    process.env.AZURE_SPEECH_REGION = "westeurope";

    const registry = resolveTtsRegistry();
    assert.deepEqual(
      registry.available.map((p) => p.name).sort(),
      ["azure", "elevenlabs"],
      "a voice can only be bound to a vendor the registry names"
    );
  });

  test("a vendor with no credentials is absent rather than an error", () => {
    process.env.AZURE_SPEECH_KEY = "az-key";
    process.env.AZURE_SPEECH_REGION = "westeurope";

    const registry = resolveTtsRegistry();
    assert.deepEqual(registry.available.map((p) => p.name), ["azure"]);
    assert.equal(registry.default.name, "azure", "inferred from the one key that exists");
  });

  test("the default provider is always reachable, even when it is not a credentialed vendor", () => {
    process.env.TTS_PROVIDER = "fixture";

    const registry = resolveTtsRegistry();
    assert.equal(registry.default.name, "fixture");
    assert.ok(
      registry.available.some((p) => p.name === "fixture"),
      "the fallback has to be bindable, or the panel cannot show what an unbound voice uses"
    );
  });

  test("local providers stay out of the picker unless they are the default", () => {
    process.env.AZURE_SPEECH_KEY = "az-key";
    process.env.AZURE_SPEECH_REGION = "westeurope";

    const names = resolveTtsRegistry().available.map((p) => p.name);
    assert.ok(!names.includes("fixture"), "checked-in speech is not a vendor to bill against");
  });

  /**
   * A binding outlives the credentials it was made against. Revoking a key must cost a
   * different-sounding voice, not a silent stream — the same choice already made for a voice
   * alias nobody has bound.
   */
  test("a vendor this deployment cannot reach falls back to the default", () => {
    process.env.AZURE_SPEECH_KEY = "az-key";
    process.env.AZURE_SPEECH_REGION = "westeurope";

    const registry = resolveTtsRegistry();
    assert.equal(registry.get("elevenlabs").name, "azure", "the key is gone; the stream is not");
    assert.equal(registry.get(undefined).name, "azure");
    assert.equal(registry.get("azure").name, "azure");
  });

  test("with no credentials at all, everything resolves to silence", () => {
    const registry = resolveTtsRegistry();
    assert.equal(registry.default.name, "silent");
    assert.equal(registry.get("elevenlabs").name, "silent");
    assert.equal(resolveTtsProvider().audible, false);
  });
});
