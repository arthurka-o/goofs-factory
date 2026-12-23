#!/usr/bin/env node
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { checkRelease } from "./release-version.mjs";

const usage = `Usage: node scripts/update-feed.mjs
  keygen <beta|stable> <private-key-directory>
  public <beta|stable> <private-key-directory>
  sign <beta|stable> <private-key-directory> <version> <sequence> <https-base-url/> <target>=<file> ...
Targets: linux-x86_64, linux-aarch64 (.AppImage); windows-x86_64, windows-aarch64 (.bin, a copy of the signed .exe).
Use a new increasing sequence per channel. Keep keys outside the checkout.
keygen and public print GOOFS_UPDATE_KEY. Redirect sign stdout to the channel's JSON file.`;

function publicKey(key) {
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Expected an Ed25519 key");
  return Buffer.from(createPublicKey(key).export({ format: "jwk" }).x, "base64url").toString("base64");
}

function channelKey(dir, channel, generate) {
  if (generate) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = relative(realpathSync(join(import.meta.dirname, "..")), realpathSync(dir));
  if (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep)) throw new Error("Keep keys outside the checkout");
  const file = join(dir, channel + ".pem");
  if (generate) {
    const { privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || (process.platform !== "win32" && (stat.mode & 0o077))) {
    throw new Error("Expected a private key file with owner-only permissions");
  }
  const key = createPrivateKey(readFileSync(file));
  const other = join(dir, channel === "beta" ? "stable.pem" : "beta.pem");
  if (existsSync(other) && publicKey(key) === publicKey(createPrivateKey(readFileSync(other)))) {
    throw new Error("Use a separate key per channel");
  }
  return key;
}

async function main([command, channel, dir, version, seq, base, ...files]) {
  if (!["keygen", "public", "sign"].includes(command) || !["beta", "stable"].includes(channel) || !dir) {
    throw new Error(usage);
  }
  if (command !== "sign") {
    if (version !== undefined) throw new Error(usage);
    return publicKey(channelKey(dir, channel, command === "keygen"));
  }
  checkRelease(channel, version);
  const sequence = Number(seq);
  if (!/^[1-9]\d*$/.test(seq) || !Number.isSafeInteger(sequence) || !files.length) throw new Error(usage);
  const origin = new URL(base);
  const local = origin.protocol === "http:" && origin.hostname === "127.0.0.1";
  if ((!local && origin.protocol !== "https:") || origin.username || origin.password || origin.search ||
      origin.hash || !origin.pathname.endsWith("/")) throw new Error("Expected an HTTPS directory URL ending in /");
  const key = channelKey(dir, channel, false);
  if (process.env.GOOFS_UPDATE_KEY && process.env.GOOFS_UPDATE_KEY !== publicKey(key)) {
    throw new Error("Signing key does not match GOOFS_UPDATE_KEY");
  }
  const app = "goofs-factory";
  const artifact = "desktop";
  const targets = {};
  const urls = new Set();
  for (const spec of files.sort()) {
    const match = /^(linux|windows)-(x86_64|aarch64)=(.+)$/.exec(spec);
    if (!match) throw new Error(usage);
    const [, os, arch, file] = match;
    const target = `${os}-${arch}`;
    const url = new URL(encodeURIComponent(basename(file)), origin).href;
    if (targets[target] || urls.has(url)) throw new Error("Use unique targets and filenames");
    if (!file.endsWith(os === "linux" ? ".AppImage" : ".bin")) throw new Error(usage);
    urls.add(url);
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of createReadStream(file)) {
      size += chunk.length;
      hash.update(chunk);
    }
    if (!size) throw new Error("Empty artifact: " + file);
    const sha256 = hash.digest("hex");
    // rune_update::trust::target_signing_message includes the final NUL.
    const message = Buffer.from([
      "rune-update-v1", "target", app, artifact, channel, sequence, version, target, size, "sha256:" + sha256, "",
    ].join("\0"));
    const signature = sign(null, message, key);
    if (!verify(null, message, createPublicKey(key), signature)) throw new Error("Invalid signature");
    targets[target] = { url, size, sha256, signature: signature.toString("base64") };
  }
  const release = { version, rollout_percent: 100, targets };
  return JSON.stringify({ schema: 1, app, artifact, channel, sequence, release }, null, 2);
}

try {
  console.log(await main(process.argv.slice(2)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
