/**
 * The icon stock: what the agent may search, and how a chosen set is drawn. Search and drawing are
 * here so the prompt, the guard and the renderer agree about what an icon in the stock is.
 */
import type { IconPalette } from "./palette";
import { multiply, parseTransform, pathBoxes, union, type Box } from "./geometry";

/** One entry in the stock, named the way its package names it. */
export interface IconRef {
  pack: string;
  style: string;
  name: string;
}

/** The one string the agent copies: a glyph's id cannot have its pack and name mismatched. */
export function refId(ref: IconRef): string {
  return `${ref.pack}/${ref.style}/${ref.name}`;
}

/** The words a glyph's name is made of, for keeping two chosen glyphs from repeating one. */
export function wordsOf(name: string): string[] {
  return tokens(name);
}

export function parseRef(id: string): IconRef {
  const [pack, style, ...name] = id.split("/");
  if (pack === undefined || style === undefined || name.length === 0) {
    throw new Error(`"${id}" is not an icon id. Copy one whole line from a search result.`);
  }
  return { pack, style, name: name.join("/") };
}

/** What the runtime provides: the index it built, and the path data behind a name. */
export interface IconStock {
  search(query: string, limit: number): IconRef[];
  /** The glyph's path data, and the square grid it was drawn on. */
  glyph(ref: IconRef): Promise<{ paths: string[]; box: number }>;
}

/** Solid weights first: every glyph in the stock is a solid shape, and this orders the packs. */
const PREFERENCE = ["phosphor:fill", "tabler:filled", "phosphor:bold"];

/** Words that appear in the packs' names but mean nothing to a search. */
const STOP = new Set(["a", "an", "the", "of", "for", "and", "to", "in", "on", "with", "that", "it"]);

/** A company mark is someone's trademark, not a goof's object. */
const BRAND = /(^|-)brand(-|$)|-logo(-|$)/;

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !STOP.has(word));
}

/** Edit distance, abandoned once it passes `limit`: the exact number only matters below it. */
export function closeEnough(a: string, b: string, limit: number): boolean {
  if (Math.abs(a.length - b.length) > limit) return false;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      best = Math.min(best, current[j]);
    }
    if (best > limit) return false;
    previous = current;
  }
  return previous[b.length] <= limit;
}

/** How many typos a word of this length may carry: the longer the word, the more forgiving. */
function budget(word: string): number {
  if (word.length <= 4) return 0;
  if (word.length <= 7) return 1;
  return 2;
}

/** Names whose words cover the query, best first, one entry per name. Tolerates typos. */
export function searchIcons(entries: IconRef[], query: string, limit: number): IconRef[] {
  const words = tokens(query);
  if (words.length === 0) return [];
  const whole = words.join(" ");
  const scored: { ref: IconRef; score: number }[] = [];

  for (const entry of entries) {
    if (BRAND.test(entry.name)) continue;
    const parts = tokens(entry.name);
    let score = parts.join(" ") === whole ? 30 : 0;
    let exactWords = 0;
    for (const word of words) {
      const exact = parts.find((part) => part === word);
      if (exact !== undefined) {
        exactWords += 1;
        score += word.length + 4;
        continue;
      }
      // A name word may begin the query ("micro" for microphone). A name word shorter than
      // four letters is too weak to be a prefix of a longer query: "bat" is not "battle".
      const prefix = parts.find((part) => part.startsWith(word) || (part.length >= 4 && word.startsWith(part)));
      if (prefix !== undefined) {
        score += word.length;
        continue;
      }
      const missed = budget(word);
      if (missed > 0 && parts.some((part) => closeEnough(word, part, missed))) score += Math.max(1, word.length - 2);
    }
    // Words beyond the ones that matched dilute the match: scissors before file-scissors.
    score -= Math.max(0, parts.length - exactWords) * 2;
    if (score > 0) scored.push({ ref: entry, score });
  }

  const best = new Map<string, { ref: IconRef; score: number }>();
  for (const candidate of scored) {
    const current = best.get(candidate.ref.name);
    const rank = (ref: IconRef): number => {
      const at = PREFERENCE.indexOf(`${ref.pack}:${ref.style}`);
      return at === -1 ? PREFERENCE.length : at;
    };
    if (current === undefined || rank(candidate.ref) < rank(current.ref)) best.set(candidate.ref.name, candidate);
  }

  return [...best.values()]
    .sort((a, b) => b.score - a.score || a.ref.name.localeCompare(b.ref.name))
    .slice(0, limit)
    .map((candidate) => candidate.ref);
}

/** Where a glyph may go. The slots are fixed so parts cannot be piled on top of each other. */
export type IconSlot = "main" | "topLeft" | "bottomRight";

export const SLOTS: Record<IconSlot, { x: number; y: number; size: number }> = {
  main: { x: 256, y: 256, size: 400 },
  topLeft: { x: 126, y: 126, size: 156 },
  bottomRight: { x: 386, y: 386, size: 156 },
};

/** What the picture is made of: one to three glyphs and the place each fills. */
export interface IconPlan {
  parts: {
    /** A glyph id copied from a search result: `pack/style/name`. */
    icon: string;
    /** Which place in the picture it fills. */
    slot: IconSlot;
    rotate: number;
    colour: "green" | "accent";
  }[];
}

/** The order glyphs fill the picture: the subject first, then the two corner badges. */
const SLOT_ORDER: IconSlot[] = ["main", "topLeft", "bottomRight"];

const SLOT_COLOUR: Record<IconSlot, IconPlan["parts"][number]["colour"]> = {
  main: "green",
  topLeft: "accent",
  bottomRight: "accent",
};

/** A stable seed: the same goof gets the same tilt every build, a different one gets its own. */
function seedOf(text: string): number {
  let hash = 2166136261;
  for (let at = 0; at < text.length; at++) {
    hash ^= text.charCodeAt(at);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** A whole number of degrees within `spread` of upright. */
export function tilt(seed: string, spread: number): number {
  return (seedOf(seed) % (2 * spread + 1)) - spread;
}

/** Draws `refs` into the three fixed places. The tilt is seeded from the goof, not from chance. */
export function planIcon(refs: IconRef[], seed: string): IconPlan {
  const parts = refs.slice(0, SLOT_ORDER.length).map((ref, at) => {
    const slot = SLOT_ORDER[at];
    return {
      icon: refId(ref),
      slot,
      rotate: tilt(`${seed}:${refId(ref)}`, slot === "main" ? 5 : 12),
      colour: SLOT_COLOUR[slot],
    };
  });
  return { parts };
}

/** A glyph's resolved geometry, ready to draw. */
export interface IconPart extends Omit<IconPlan["parts"][number], "icon"> {
  paths: string[];
  box: number;
}

/** The ink outline at the main slot's size; a badge is drawn smaller, so its stroke is too. */
const OUTLINE = 18;

/** The glyph's own extent, from its path data: packs pad their grid differently, and a badge must fit. */
function localBox(part: IconPart): Box {
  return union(part.paths.flatMap((d) => pathBoxes(d))) ?? { x1: 0, y1: 0, x2: part.box, y2: part.box };
}

/** The least empty space the fit leaves at the canvas edge: the outline must not touch it. */
const MARGIN = 4;

/** Draws the parts in the places they name: one in the middle, two badges on the corners. */
export function composeIcon(parts: IconPart[], palette: IconPalette): string {
  const drawn = parts.map((part) => {
    const slot = SLOTS[part.slot];
    const box = localBox(part);
    const width = Math.max(box.x2 - box.x1, 1e-6);
    const height = Math.max(box.y2 - box.y1, 1e-6);
    const centreX = (box.x1 + box.x2) / 2;
    const centreY = (box.y1 + box.y2) / 2;
    const weight = slot.size / SLOTS.main.size;
    const stroke = OUTLINE * weight;
    const radians = (part.rotate * Math.PI) / 180;
    const cos = Math.abs(Math.cos(radians));
    const sin = Math.abs(Math.sin(radians));
    // How far the tilted box reaches from the slot's centre, in glyph units.
    const reachX = (cos * width + sin * height) / 2;
    const reachY = (sin * width + cos * height) / 2;
    const reach = Math.max(reachX, reachY, 1e-6);
    const room = Math.min(slot.x, 512 - slot.x, slot.y, 512 - slot.y) - MARGIN - stroke / 2;
    // Fit the painted extent, not the declared grid: otherwise a padded glyph reads smaller.
    const scale = Math.min(slot.size / Math.max(width, height), room / reach);
    const body = part.paths
      .map(
        (d) =>
          `<path d="${d}" fill="${palette[part.colour]}" stroke="${palette.ink}" stroke-width="${stroke / scale}" stroke-linejoin="round"/>`
      )
      .join("");
    const matrix = multiply(
      multiply([1, 0, 0, 1, slot.x, slot.y], parseTransform(`rotate(${part.rotate})`)),
      [scale, 0, 0, scale, -centreX * scale, -centreY * scale]
    );
    const [a, b, c, d, e, f] = matrix;
    return `<g transform="matrix(${a} ${b} ${c} ${d} ${e} ${f})">${body}</g>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">\n${drawn.join("\n")}\n</svg>`;
}
