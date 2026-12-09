/** The icon stock, backed by the index the build wrote and by the packs' own files on disk. */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { searchIcons, type IconRef, type IconStock } from "@goofs/harness";

interface Catalogue {
  entries: IconRef[];
}

/** Where a glyph lives, per pack. The major version matches the release the index was built from. */
function urlOf(ref: IconRef): string {
  if (ref.pack === "phosphor") {
    return `https://unpkg.com/@phosphor-icons/core@2/assets/${ref.style}/${ref.name}-${ref.style}.svg`;
  }
  if (ref.pack === "tabler") {
    return `https://unpkg.com/@tabler/icons@3/icons/${ref.style}/${ref.name}.svg`;
  }
  throw new Error(`No source for the ${ref.pack} pack.`);
}

/** The square grid a pack draws on: Phosphor 256, Tabler 24. */
function boxOf(source: string): number {
  const match = /viewBox\s*=\s*["'][^"']*?\s([\d.]+)["']/.exec(source);
  return match === null ? 256 : Number(match[1]);
}

/** One attribute's value in a tag's attribute text, if it sets it. */
function attrOf(attrs: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(attrs);
  return match?.[1];
}

/** The glyph's filled paths. A pack's frame path, `M0 0h24v24H0z` with `fill="none"`, would draw a box. */
function readGlyph(source: string): string[] {
  const root = /<svg\b[^>]*>/.exec(source)?.[0] ?? "";
  const fill = attrOf(root, "fill") ?? "currentColor";

  const paths: string[] = [];
  for (const [, attrs] of source.matchAll(/<path\b([^>]*?)\/?>/g)) {
    if ((attrOf(attrs, "fill") ?? fill) === "none") continue;
    const d = /(?:^|\s)d\s*=\s*"([^"]*)"/.exec(attrs)?.[1];
    if (d !== undefined) paths.push(d);
  }
  return paths;
}

/** A fetch that hangs must not hold a run's only job slot. */
const FETCH_TIMEOUT = 15_000;

export function createIconStock(options: { cataloguePath: string; cacheDir: string }): IconStock {
  const { entries } = JSON.parse(readFileSync(options.cataloguePath, "utf8")) as Catalogue;
  mkdirSync(options.cacheDir, { recursive: true });

  return {
    search: (query, limit) => searchIcons(entries, query, limit),

    async glyph(ref) {
      const file = join(options.cacheDir, `${ref.pack}-${ref.style}-${ref.name}.svg`);
      if (!existsSync(file)) {
        const response = await fetch(urlOf(ref), { signal: AbortSignal.timeout(FETCH_TIMEOUT) });
        if (!response.ok) {
          throw new Error(`${ref.name}: the ${ref.pack} pack answered ${response.status}`);
        }
        const source = await response.text();
        const paths = readGlyph(source);
        if (paths.length === 0) throw new Error(`${ref.name}: no path data in ${ref.pack}/${ref.style}`);
        // Validate before writing, and rename into place: a half-written file would never refetch.
        const temp = `${file}.${randomUUID()}.tmp`;
        writeFileSync(temp, source);
        renameSync(temp, file);
        return { paths, box: boxOf(source) };
      }
      const source = readFileSync(file, "utf8");
      const paths = readGlyph(source);
      if (paths.length === 0) throw new Error(`${ref.name}: no path data in ${ref.pack}/${ref.style}`);
      return { paths, box: boxOf(source) };
    },
  };
}
