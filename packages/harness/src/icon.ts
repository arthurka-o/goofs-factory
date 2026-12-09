/** The icon stage: the goof's objects in, a composed mark out. */
import type { Harness, HarnessDeps, IconInput, IconResult } from "./api";
import { CAPS } from "./caps";
import { addUsage } from "./ports";
import { formatScenarios, renderPrompt } from "./prompts";
import { iconKeywordsSchema, iconShapesSchema } from "./schemas";
import { runStage } from "./stage";
import { composeIcon, parseRef, planIcon, wordsOf, type IconPart, type IconRef, type IconStock } from "./stock";

/** How many words the stage may use, and how many glyphs the picture holds. */
const MAX_KEYWORDS = 20;
const MAX_GLYPHS = 3;

interface Glyph {
  ref: IconRef;
  paths: string[];
  box: number;
}

/** Interface furniture: a word on a panel, never the object a goof is about. */
const CHROME = new Set([
  "play", "pause", "stop", "skip", "settings", "command", "layout", "panel", "screen", "button",
  "toggle", "slider", "menu", "window", "list", "grid", "label", "chart", "table", "device",
  "clipboard", "form", "input", "switch", "control", "overlay", "arrow", "circle", "view",
  "live", "category", "tag", "badge", "preview",
]);

const isChrome = (ref: IconRef): boolean => wordsOf(ref.name).some((word) => CHROME.has(word));

/** One drawable glyph per keyword; concrete objects first, chrome only fills what is left. */
async function pickGlyphs(stock: IconStock, keywords: string[]): Promise<Glyph[]> {
  const queue = [...keywords];
  const picked: Glyph[] = [];
  const seen = new Set<string>();
  const used = new Set<string>();

  const pass = async (allowChrome: boolean): Promise<void> => {
    for (let at = 0; at < queue.length; at++) {
      if (picked.length === MAX_GLYPHS) return;
      const keyword = queue[at]!;
      const candidates = stock
        .search(keyword, 8)
        .filter((ref) => !seen.has(ref.name))
        // chess and chess-bishop are one object drawn twice, not a subject and a detail.
        .filter((ref) => !wordsOf(ref.name).some((word) => used.has(word)));

      for (const ref of candidates) {
        // Deferred, not skipped: a later concrete object beats an earlier piece of furniture.
        if (!allowChrome && isChrome(ref)) continue;
        seen.add(ref.name);
        try {
          const glyph = { ref, ...(await stock.glyph(ref)) };
          picked.push(glyph);
          for (const word of wordsOf(glyph.ref.name)) used.add(word);
          break;
        } catch {
          // A name with no path data cannot be drawn; the next match for this word may be.
        }
      }
    }
  };

  await pass(false);
  if (picked.length < MAX_GLYPHS) await pass(true);
  return picked;
}

/** The glyph a shape names: its name ends in the shape's own word, so "rock" cannot be "rocket". */
function shapeGlyph(stock: IconStock, shape: string): string {
  const parts = wordsOf(shape);
  const head = parts[parts.length - 1];
  if (head === undefined) return "";
  const hit = stock.search(shape, 8).find((ref) => wordsOf(ref.name).at(-1) === head);
  return hit?.name ?? "";
}

/** The glyph whose whole name is the word: "scissors" is itself, "paper" is not toilet-paper. */
function exactGlyph(stock: IconStock, word: string): string {
  const parts = wordsOf(word);
  if (parts.length !== 1) return "";
  const hit = stock.search(word, 8).find((ref) => {
    const name = wordsOf(ref.name);
    return name.length === 1 && name[0] === parts[0];
  });
  return hit?.name ?? "";
}

/**
 * A played set's glyphs in the goof's own order. The name's subject becomes the main when it is one
 * of the set, so a goof called after one symbol keeps that symbol in the centre.
 */
async function pickSetGlyphs(
  stock: IconStock,
  members: { member: string; shown: string }[],
  subjectName: string | undefined
): Promise<Glyph[]> {
  const picked: Glyph[] = [];
  const seen = new Set<string>();

  /** A shape may end a glyph's name ("fist" in hand-fist); a symbol's own name must be the whole one. */
  const take = async (word: string, whole: boolean): Promise<boolean> => {
    const parts = wordsOf(word);
    const head = parts[parts.length - 1];
    if (head === undefined) return false;
    for (const ref of stock.search(word, 8)) {
      // A fist and an open palm share the word "hand"; in a set they are still two symbols.
      if (seen.has(ref.name)) continue;
      const name = wordsOf(ref.name);
      if (whole ? name.length !== 1 || name[0] !== head : name.at(-1) !== head) continue;
      seen.add(ref.name);
      try {
        picked.push({ ref, ...(await stock.glyph(ref)) });
        return true;
      } catch {
        // A name with no path data cannot be drawn; the next match for this shape may be.
      }
    }
    return false;
  };

  for (const member of members) {
    if (picked.length === MAX_GLYPHS) break;
    // The shape's own name, then the symbol's exact name: "blades" is not in the stock, and
    // "paper" must not become toilet-paper just because the tool is named after it.
    if (!(await take(member.shown.trim().toLowerCase(), false))) {
      await take(member.member.trim().toLowerCase(), true);
    }
  }

  if (subjectName === undefined) return picked;
  const at = picked.findIndex((glyph) => glyph.ref.name === subjectName);
  if (at > 0) picked.unshift(...picked.splice(at, 1));
  return picked;
}

/** The words of a glyph id, for the idea and the sentence a screen reader gets. */
const humanize = (ref: IconRef): string => ref.name.replace(/-/g, " ");

/** Names the goof's objects in one cheap call, then draws whichever glyphs the stock has. */
export function createIcon(deps: HarnessDeps): Harness["icon"] {
  return async (input: IconInput): Promise<IconResult> => {
    const stage = await runStage(
      { model: deps.model, emit: input.emit, signal: input.signal },
      {
        name: "icon",
        system: renderPrompt("system-icon", {}),
        prompt: renderPrompt("icon-keywords", {
          name: input.name,
          description: input.description,
          scenarios: formatScenarios(input.scenarios),
        }),
        schema: iconKeywordsSchema,
        caps: CAPS.icon,
        corrections: 3,
        // A set's shape is the picture of the symbol, not its name: the answer is asked again when
        // the stock cannot draw a shape, or when two symbols land on the same glyph.
        after: (answer) => {
          if (answer.played !== true) return "";
          // Only the symbols the picture can hold matter; a five-symbol set still draws its first three.
          const members = (answer.members ?? []).slice(0, MAX_GLYPHS);
          if (members.length < 2) return "";
          const glyphs = members.map((member) => shapeGlyph(input.stock, member.shown));
          // Repeating the symbol's name is fine when the stock draws that word itself: scissors is
          // a picture. It is the problem when the symbol is an idea, like rock or paper.
          const named = members.filter(
            (member) =>
              wordsOf(member.shown).join(" ") === wordsOf(member.member).join(" ") &&
              exactGlyph(input.stock, member.shown) === ""
          );
          const missing = members.filter((_member, at) => glyphs[at] === "").map((member) => member.shown);
          const drawn = glyphs.filter((name) => name !== "");
          if (named.length === 0 && missing.length === 0 && new Set(drawn).size === drawn.length) return "";
          const why =
            named.length > 0
              ? `shown repeats the symbol's own name for ${named.map((member) => member.member).join(", ")}.`
              : missing.length > 0
                ? `The stock has no glyph of ${missing.join(", ")}.`
                : "Two symbols come out as the same glyph.";
          return (
            `${why} Answer again: shown is the one-word shape a player makes with their hand, or the ` +
            "object they hold up, and the set must draw as different glyphs."
          );
        },
      }
    );

    // A word the name already covers adds nothing: the name is searched before these.
    const fromName = new Set(wordsOf(input.name));
    const named = stage.object.keywords
      .map((word) => word.trim().toLowerCase())
      .filter((word) => word.length > 0 && !fromName.has(word))
      .slice(0, MAX_KEYWORDS);

    let usage = stage.usage;

    // The answer's subject is the whole goof in one picture; the name is the fallback when the
    // subject cannot be drawn, and the keywords fill what is left.
    const subject = (stage.object.subject ?? "").trim().toLowerCase();
    let glyphs = await pickGlyphs(
      input.stock,
      [subject, input.name, ...named].filter((word) => word.length > 0)
    );

    // A goof that is a reskin of a small played set is that set: the name's subject keeps the
    // centre when it is one of the symbols, and the other symbols take the two badges.
    const members = (stage.object.members ?? []).slice(0, MAX_GLYPHS);
    const expected = members.length;
    if (stage.object.played === true && expected >= 2) {
      // The goof's own name keeps the centre: "Rock Paper Scissors" puts scissors there even
      // when the answer's subject is the fist.
      const nameGlyph = input.stock.search(input.name, 1)[0]?.name;
      let set = await pickSetGlyphs(input.stock, members, nameGlyph ?? glyphs[0]?.ref.name);
      // A stubborn answer keeps naming the symbols instead of the shapes. One closed-vocabulary
      // call asks for the picture a player shows; the stock then decides what can be drawn.
      if (set.length < expected) {
        const repaired = await runStage(
          { model: deps.model, emit: input.emit, signal: input.signal },
          {
            name: "icon",
            system: renderPrompt("system-icon", {}),
            prompt: renderPrompt("icon-set-repair", {
              name: input.name,
              symbols: members.map((member) => member.member).join(", "),
            }),
            schema: iconShapesSchema,
            caps: CAPS.icon,
          }
        );
        const shapes = repaired.object.shapes.map((shape) => ({
          member: shape.symbol,
          shown: shape.shown,
        }));
        usage = addUsage(usage, [repaired.usage]);
        const again = await pickSetGlyphs(input.stock, shapes, nameGlyph ?? glyphs[0]?.ref.name);
        if (again.length === expected) set = again;
      }
      // A played set must look like one: the subject is in it, or two symbols share a name word.
      const shares = (one: Glyph, other: Glyph): boolean =>
        wordsOf(one.ref.name).some((word) => wordsOf(other.ref.name).includes(word));
      const related =
        glyphs.length === 0 ||
        (glyphs[0] !== undefined &&
          (set.some((glyph) => glyph.ref.name === glyphs[0]!.ref.name) ||
            set.some((one, at) => set.some((other, index) => index !== at && shares(one, other)))));
      if (set.length === expected && related) glyphs = set;
    }

    if (glyphs.length === 0) {
      throw new Error(`No glyph in the stock matches "${input.name}".`);
    }

    const plan = planIcon(glyphs.map((glyph) => glyph.ref), input.name);
    const parts: IconPart[] = plan.parts.map((part, at) => ({
      ...part,
      paths: glyphs[at].paths,
      box: glyphs[at].box,
    }));

    const svg = composeIcon(parts, input.palette);

    const words = plan.parts.map((part) => humanize(parseRef(part.icon)));
    return {
      idea: words.join(" + "),
      keywords: named,
      alt: `An icon of ${words.join(", ")}.`,
      svg,
      plan,
      usage,
    };
  };
}
