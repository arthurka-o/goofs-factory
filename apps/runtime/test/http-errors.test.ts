import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { createDb, type Db } from "@goofs/db";
import { env } from "../src/env";
import { createHttpServer } from "../src/http-server";

/**
 * A route that throws answers 500 — it does not drop the connection.
 *
 * The routes that look an instance up and refuse it are written as a wrapper around the
 * handler, and that wrapper is asynchronous. A handler that throws inside it therefore rejects
 * rather than throwing, and whether that rejection reaches the error handler is a property of
 * the framework version, not of this code: Express 5 forwards a rejected handler to the error
 * middleware, and Express 4 would not have.
 *
 * That is exactly the kind of thing that changes quietly when the framework moves under the
 * code, and nothing here pinned it. This pins it: the answer is 500 with the error message in
 * it, whichever way the handler threw.
 */

const headers = { authorization: `Bearer ${env.internalApiToken}` };

let dir: string;
let db: Db;
let server: Server;
let base: string;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-http-errors-"));
  db = createDb(join(dir, "goofs.db"));
  server = createServer(
    createHttpServer({
      db,
      manager: {} as never,
      simulated: {} as never,
      runs: { get: () => { throw new Error("the job map is on fire"); } } as never,
    })
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("a route that throws", () => {
  test("answers 500 with the message, outside a wrapper", async () => {
    const res = await fetch(`${base}/goofs/jobs/anything?streamerId=someone`, { headers });

    assert.equal(res.status, 500);
    const body = (await res.json()) as { ok: boolean; error: string };
    assert.equal(body.ok, false);
    assert.match(body.error, /the job map is on fire/);
  });

  test("answers 500 with the message, inside the instance wrapper", async () => {
    // The lookup itself throws, which is the earliest thing the wrapper does.
    const broken = new Proxy(db, {
      get(target, property) {
        if (property === "select") {
          return () => {
            throw new Error("the database is on fire");
          };
        }
        return Reflect.get(target, property);
      },
    }) as Db;

    const brokenServer = createServer(
      createHttpServer({
        db: broken,
        manager: {} as never,
        simulated: {} as never,
        runs: {} as never,
      })
    );
    await new Promise<void>((resolve) => brokenServer.listen(0, "127.0.0.1", resolve));
    const address = brokenServer.address();
    assert.ok(address && typeof address === "object");

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/instances/whatever/versions`, { headers });
      assert.equal(res.status, 500);
      const body = (await res.json()) as { ok: boolean; error: string };
      assert.equal(body.ok, false);
      assert.match(body.error, /the database is on fire/);
    } finally {
      await new Promise<void>((resolve) => brokenServer.close(() => resolve()));
    }
  });
});
