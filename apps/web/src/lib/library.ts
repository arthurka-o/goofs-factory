/**
 * MOCK. The goof library — the free tier's "3 static goofs a month, picked from the library"
 * ([Business Model]) — does not exist yet. `goof_definitions.visibility` has a `"library"` value
 * and nothing writes it.
 *
 * These entries are drawn from the DougDoug reference set in `docs/Goof Catalog.md` so the
 * dashboard shows what the shelf is *for*. The "Add to channel" button is inert on purpose.
 */
export interface LibraryGoof {
  id: string;
  name: string;
  blurb: string;
  needs: string[];
}

export const LIBRARY_PREVIEW: LibraryGoof[] = [
  {
    id: "chat-agent-geoguessr",
    name: "Chat as one agent",
    blurb:
      "A persona reads chat during a listening window and commits one answer as the whole chat's guess. Swap the game, tweak the prompt.",
    needs: ["chat", "LLM"],
  },
  {
    id: "ai-general",
    name: "The AI General",
    blurb:
      "Chat shouts suggestions; a stern white-haired commander summarises them into one spoken order against a lone challenger.",
    needs: ["chat", "LLM", "speech"],
  },
  {
    id: "chat-bingo",
    name: "Chat Bingo",
    blurb:
      "A board of squares your chat fills in. You mark them as they come true; first line wins.",
    needs: ["chat"],
  },
  {
    id: "viewer-spotlight",
    name: "Viewer Spotlight",
    blurb:
      "Pick one viewer from the pool, put their name on stream, and read their messages aloud in a voice you choose.",
    needs: ["chat", "speech"],
  },
  {
    id: "deranged-cast",
    name: "Deranged AI Cast",
    blurb:
      "Three LLM characters with fixed personas and their own voices take turns, argue, and narrate whatever you're playing.",
    needs: ["LLM", "speech"],
  },
  {
    id: "hype-meter",
    name: "Hype Meter",
    blurb:
      "A bar on the overlay that fills as chat spams a keyword and drains when they stop. A button resets it.",
    needs: ["chat"],
  },
];
