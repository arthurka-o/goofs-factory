import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { applyPref, readPref, resolve, THEME_CHANGE } from "../src/lib/theme";

/** The theme module reaches for `window` and `document`; the tests hand it both. */
function stub(stored: string | null, prefersLight: boolean) {
  const state = { stored, prefersLight, events: [] as string[] };
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: () => state.stored,
      setItem: (_key: string, value: string) => {
        state.stored = value;
      },
    },
    matchMedia: () => ({ matches: state.prefersLight }),
    dispatchEvent: (event: Event) => {
      state.events.push(event.type);
      return true;
    },
  };
  (globalThis as { document?: unknown }).document = {
    documentElement: { dataset: {} as Record<string, string> },
  };
  return state;
}

describe("the stored preference", () => {
  test("nothing stored means dark", () => {
    stub(null, false);
    assert.equal(readPref(), "dark");
  });

  test("a stored preference is read back", () => {
    stub("light", false);
    assert.equal(readPref(), "light");
    stub("system", false);
    assert.equal(readPref(), "system");
  });

  test("a preference this version does not know falls back to dark", () => {
    stub("neon", false);
    assert.equal(readPref(), "dark");
  });
});

describe("resolving a preference", () => {
  test("system follows the device", () => {
    stub(null, true);
    assert.equal(resolve("system"), "light");
    stub(null, false);
    assert.equal(resolve("system"), "dark");
  });

  test("an explicit choice beats the device", () => {
    stub(null, true);
    assert.equal(resolve("dark"), "dark");
    assert.equal(resolve("light"), "light");
  });
});

describe("applying a preference", () => {
  test("the resolved theme lands on the document", () => {
    stub(null, true);
    assert.equal(applyPref("system"), "light");
    const root = (globalThis as { document: { documentElement: { dataset: Record<string, string> } } })
      .document.documentElement;
    assert.equal(root.dataset.theme, "light");
  });

  test("a change is announced once, and not for the same theme", () => {
    const state = stub(null, false);
    applyPref("light");
    applyPref("light");
    assert.deepEqual(state.events, [THEME_CHANGE]);
  });
});
