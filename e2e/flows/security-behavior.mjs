import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { startDesktop } from "../lib/desktop.mjs";
import { assert, expectRpcError, freePort, sha256Hex } from "../lib/util.mjs";

export default async function run() {
  const port = await freePort();
  let hits = 0;
  const probe = createServer((req, res) => {
    hits += 1;
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("leak");
  });
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(port, "127.0.0.1", resolve);
  });
  const desktop = await startDesktop({ env: { GOOFS_TEST_SECRET: "sidecar-must-not-see-this" } });
  try {
    const libraryKey = readFileSync(join(desktop.profile, "resources", "library.pub"), "utf8").trim();
    const updateKey = readFileSync(join(desktop.profile, "resources", "update.pub"), "utf8").trim();
    assert(/^[0-9a-fA-F]{64}$/.test(libraryKey) && /^[0-9a-fA-F]{64}$/.test(updateKey), "the bundled trust store carries library and update public keys");

    const body = Buffer.from("unsigned trusted-artifact bytes");
    const refused = await expectRpcError(
      desktop.rpc("library.cache", {
        id: "unsigned-trust-probe",
        channel: "curated",
        version: "1.0.0",
        digest: sha256Hex(body),
        bodyBase64: body.toString("base64"),
        signature: "00".repeat(64),
      }),
      "invalid_signature",
    );
    assert(refused && refused.code === "invalid_signature", "the bundled key fails closed for a wrong library signature");

    const result = await desktop.rpc("sidecar.confinementProbe", { port });
    assert(result.envSecret === null, "sidecar jobs run with a cleared environment");
    assert(result.secretRead !== "probe-secret-value" && typeof result.secretRead === "string", "sidecar jobs cannot read a file outside their binds: " + result.secretRead);
    assert(result.scratchWrite === "ok", "sidecar jobs can write their own scratch directory");
    assert(result.resourceRead === true, "sidecar jobs can read pinned resources");
    assert(result.resourceWrite !== "allowed", "sidecar jobs cannot write read-only resources: " + result.resourceWrite);
    assert(typeof result.network !== "number", "sidecar jobs cannot reach a loopback HTTP server: " + result.network);
    assert(hits === 0, "the blocked sidecar network probe never reached the HTTP server");
  } finally {
    await desktop.close();
    await new Promise((resolve) => probe.close(resolve));
  }
}
