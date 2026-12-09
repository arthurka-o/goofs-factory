/** Builds the icon stock index: every solid name Phosphor and Tabler ship, so the stage can search it. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "../src/env";

interface Source {
  pack: string;
  style: string;
  listing: string;
  /** How the file name is written, so the index keeps the bare icon name. */
  suffix: string;
}

const SOURCES: Source[] = [
  { pack: "phosphor", style: "fill", listing: "https://unpkg.com/@phosphor-icons/core@2/assets/fill/", suffix: "-fill" },
  { pack: "phosphor", style: "bold", listing: "https://unpkg.com/@phosphor-icons/core@2/assets/bold/", suffix: "-bold" },
  { pack: "tabler", style: "filled", listing: "https://unpkg.com/@tabler/icons@3/icons/filled/", suffix: "" },
];

const entries: { pack: string; style: string; name: string }[] = [];

for (const source of SOURCES) {
  const response = await fetch(`${source.listing}?meta`);
  if (!response.ok) {
    console.log(`${source.pack}/${source.style}: ${response.status} — skipped`);
    continue;
  }
  const meta = (await response.json()) as { files: { path: string }[] };
  const names = meta.files
    .map((file) => file.path.split("/").pop() ?? "")
    .filter((file) => file.endsWith(".svg"))
    .map((file) =>
      source.suffix === "" ? file.replace(/\.svg$/, "") : file.replace(/\.svg$/, "").replace(new RegExp(`${source.suffix}$`), "")
    );
  const unique = [...new Set(names)];
  for (const name of unique) entries.push({ pack: source.pack, style: source.style, name });
  console.log(`${source.pack}/${source.style}: ${unique.length}`);
}

const dir = env.iconDir;
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "catalogue.json"), JSON.stringify({ entries }, null, 0));
console.log(`\n${entries.length} icons in the stock`);
