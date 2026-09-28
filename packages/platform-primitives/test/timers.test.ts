import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { TestTimers } from "../src/timers";

/**
 * A clock and a settle, wired the way `runGoofTests` wires them: the timers read the same
 * logical clock the harness moves, and firing drains pending work between batches.
 */
function harness(options: { maxFiresPerAdvance?: number } = {}) {
  const state = { clock: 1_000 };
  const timers = new TestTimers({
    now: () => state.clock,
    ...(options.maxFiresPerAdvance === undefined
      ? {}
      : { maxFiresPerAdvance: options.maxFiresPerAdvance }),
  });
  const drain: string[] = [];
  const settle = async (): Promise<void> => {
    drain.push("settle");
  };
  return {
    state,
    timers,
    drain,
    /** Move the clock, fire what comes due, then settle — what `test.advance` does. */
    async advance(ms: number) {
      state.clock += ms;
      await timers.fireDue(settle);
      await settle();
    },
  };
}

const noop = async () => {};

describe("a fake timer", () => {
  test("does not fire before its deadline", async () => {
    const h = harness();
    h.timers.install();
    let fired = 0;
    setTimeout(() => fired++, 5_000);

    await h.advance(4_999);
    assert.equal(fired, 0, "just short of the deadline is still just short");

    await h.advance(1);
    assert.equal(fired, 1);

    h.timers.restore();
  });

  test("fires in deadline order, not the order it was set", async () => {
    const h = harness();
    h.timers.install();
    const order: string[] = [];
    setTimeout(() => order.push("late"), 3_000);
    setTimeout(() => order.push("early"), 1_000);

    await h.advance(5_000);
    assert.deepEqual(order, ["early", "late"]);

    h.timers.restore();
  });

  test("breaks a same-instant tie in the order the timers were set", async () => {
    const h = harness();
    h.timers.install();
    const order: string[] = [];
    setTimeout(() => order.push("first"), 0);
    setTimeout(() => order.push("second"), 0);
    setTimeout(() => order.push("third"), 0);

    await h.advance(0);
    assert.deepEqual(order, ["first", "second", "third"]);

    h.timers.restore();
  });

  test("runs a chain of delays, settling between each", async () => {
    const h = harness();
    h.timers.install();
    const order: string[] = [];
    setTimeout(() => {
      order.push("a");
      setTimeout(() => order.push("b"), 1_000);
    }, 1_000);

    await h.advance(1_000);
    assert.deepEqual(order, ["a"], "the second link is scheduled, not fired");

    await h.advance(1_000);
    assert.deepEqual(order, ["a", "b"]);
    // Two settles per advance: one after the batch it fired, one after the clock is put back.
    assert.equal(h.drain.length, 4);

    h.timers.restore();
  });

  test("an interval repeats within the window, and only within it", async () => {
    const h = harness();
    h.timers.install();
    let fired = 0;
    const handle = setInterval(() => fired++, 1_000);

    await h.advance(2_500);
    assert.equal(fired, 2, "two whole periods inside 2.5s");

    await h.advance(10_000);
    assert.equal(fired, 12);

    clearInterval(handle);
    await h.advance(10_000);
    assert.equal(fired, 12, "a cleared interval stops");

    h.timers.restore();
  });

  test("clearTimeout from inside a callback cancels the rest of the batch", async () => {
    const h = harness();
    h.timers.install();
    const order: string[] = [];
    // A handle, so the third callback can cancel the second's. The shim hands back a number
    // while the global's own type is Node's `Timeout` — they are the same value, only the
    // declaration is not, and the test still goes through the swapped global on purpose.
    const handleOf = globalThis.setTimeout as unknown as (
      callback: () => void,
      ms?: number
    ) => number;
    let second = 0;
    setTimeout(() => order.push("cancels"), 0);
    setTimeout(() => {
      second = handleOf(() => order.push("never"), 0);
    }, 0);
    setTimeout(() => {
      clearTimeout(second);
      order.push("cleared");
    }, 0);

    await h.advance(0);
    assert.deepEqual(order, ["cancels", "cleared"]);

    h.timers.restore();
  });

  test("an interval can cancel itself from inside its own callback", async () => {
    const h = harness();
    h.timers.install();
    let fired = 0;
    const handle = setInterval(() => {
      fired++;
      if (fired === 2) clearInterval(handle);
    }, 1_000);

    await h.advance(60_000);
    assert.equal(fired, 2, "the reschedule happens before the callback, so this can win");

    h.timers.restore();
  });

  test("a zero-delay interval is bounded rather than a hang", async () => {
    const h = harness({ maxFiresPerAdvance: 10 });
    h.timers.install();
    let fired = 0;
    setInterval(() => fired++, 0);

    const ran = await (async () => {
      h.state.clock += 1;
      return h.timers.fireDue(noop);
    })();

    assert.equal(ran, 10);
    assert.equal(fired, 10);

    h.timers.restore();
  });

  test("negative, NaN and missing delays all mean now", async () => {
    const h = harness();
    h.timers.install();
    const order: string[] = [];
    setTimeout(() => order.push("negative"), -1_000);
    setTimeout(() => order.push("nan"), Number.NaN);
    setTimeout(() => order.push("missing"));

    await h.advance(0);
    assert.deepEqual(order, ["negative", "nan", "missing"]);

    h.timers.restore();
  });

  test("passes the extra arguments through, as the real one does", async () => {
    const h = harness();
    h.timers.install();
    let seen: unknown[] = [];
    (setTimeout as unknown as (...a: unknown[]) => number)((...args: unknown[]) => {
      seen = args;
    }, 1_000, "a", 2);

    await h.advance(1_000);
    assert.deepEqual(seen, ["a", 2]);

    h.timers.restore();
  });

  test("install and restore put the real globals back", async () => {
    const real = globalThis.setTimeout;
    const h = harness();
    assert.equal(globalThis.setTimeout, real, "constructing one changes nothing");

    h.timers.install();
    assert.notEqual(globalThis.setTimeout, real, "installing swaps them");

    h.timers.install();
    assert.notEqual(globalThis.setTimeout, real, "installing twice does not capture the shim");

    h.timers.restore();
    assert.equal(globalThis.setTimeout, real, "restoring hands back the original");

    h.timers.restore();
    assert.equal(globalThis.setTimeout, real, "restoring twice is a no-op");
  });

  test("a real timer scheduled after restore still runs on the real clock", async () => {
    const h = harness();
    h.timers.install();
    h.timers.restore();

    // The harness itself is the only thing that can catch this one wrong, so it uses the real
    // setTimeout: if restore left the shim in place, this timer would need an advance() that
    // never comes, and the test would time out rather than fail cleanly.
    const ran = await new Promise<boolean>((resolve) => {
      globalThis.setTimeout(() => resolve(true), 1);
    });
    assert.equal(ran, true);
  });
});
