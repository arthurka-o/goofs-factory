import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Hosted runners have the VC++ redistributable, so a successful launch can hide a missing DLL on clean PCs.
export function checkWindowsRuntime(exe, resources) {
  const binary = readFileSync(exe);
  for (const size of [16, 24, 32, 48, 64, 128, 256]) {
    const icon = readFileSync(new URL(`../../assets/icons/${size}.png`, import.meta.url));
    if (!binary.includes(icon)) throw new Error(`${exe} is missing the ${size}px app icon`);
  }
  const binaries = readdirSync(resources, { recursive: true })
    .filter(file => /\.(exe|dll|node)$/i.test(file))
    .map(file => join(resources, file));
  for (const file of [exe, ...binaries]) {
    const imports = execFileSync("llvm-readobj", ["--coff-imports", file], { encoding: "utf8" });
    const runtime = imports.match(/^\s*Name:\s*((?:VCRUNTIME|MSVCP|CONCRT|VCOMP|VCCORLIB)14[\w.]*\.dll)/im);
    if (runtime) throw new Error(`${file} requires the Visual C++ redistributable: ${runtime[1]}`);
  }
}
