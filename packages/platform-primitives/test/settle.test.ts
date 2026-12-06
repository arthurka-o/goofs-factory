import assert from "node:assert/strict";
import { test } from "node:test";
import { AssertionFailed, settle } from "../src/testing";

/**
 * The settle loop, on its own.
 *
 * It is the one piece of the harness the runtime's take path shares, so its contract is the
 * contract both paths rest on: wait until the work has stopped, and say whether it did.
 */

test("waits for the work that is in flight", async () => {
  const pending: Promise<unknown>[] = [];
  let ran = 0;
  pending.push(
    Promise.resolve().then(() => {
      ran += 1;
    })
  );

  const stopped = await settle(() => pending);

  assert.equal(stopped, true, "the work stopped");
  assert.equal(ran, 1, "and it ran before the settle returned");
});

test("waits for the work a settled promise starts", async () => {
  const pending: Promise<unknown>[] = [];
  const order: string[] = [];

  pending.push(
    Promise.resolve().then(() => {
      order.push("first");
      // The shape the loop exists for: a settled promise's continuation registers more work.
      pending.push(
        Promise.resolve().then(() => {
          order.push("second");
        })
      );
    })
  );

  const stopped = await settle(() => pending);

  assert.equal(stopped, true, "the work stopped");
  assert.deepEqual(order, ["first", "second"], "both rounds of work ran");
});

test("says so when the work never stops", async () => {
  const pending: Promise<unknown>[] = [];
  let running = true;
  // Refilled from a macrotask, not a microtask: a microtask would run the whole chain in one
  // drain and never let the loop's own round happen.
  const refill = (): void => {
    pending.push(
      new Promise<void>((resolve) => {
        setImmediate(() => {
          resolve();
          if (running) refill();
        });
      })
    );
  };
  refill();

  const stopped = await settle(() => pending);
  running = false;

  assert.equal(stopped, false, "the cap was reached");
});

test("a queue that has gone away means there is nothing to wait for", async () => {
  const stopped = await settle(() => null);
  assert.equal(stopped, true, "nothing was pending, so nothing was waited for");
});

test("the check fails the work with the message it returns", async () => {
  const pending: Promise<unknown>[] = [];
  let checks = 0;

  await assert.rejects(
    () =>
      settle(
        () => pending,
        () => {
          checks += 1;
          return "a pin the goof could never have received";
        }
      ),
    (err: unknown) => {
      assert.ok(err instanceof AssertionFailed, "the work failed with the harness's own failure");
      assert.equal(
        (err as Error).message,
        "a pin the goof could never have received",
        "and with the message the check gave it"
      );
      return true;
    }
  );
  assert.equal(checks, 1, "the check ran once, after the first round");
});
