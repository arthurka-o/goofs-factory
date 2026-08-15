Concrete goof examples (Doug Doug-inspired, per [Vision](Vision.md)), used to shape what primitives we need and what the MVP should prove out. List is not final — more goofs to be added as we think of them.

Every goof has three components ([Architecture](Architecture.md)): **overlay** (OBS browser source), **backend** (the script driving the logic), **control panel** (the streamer-facing controls on our site). Each entry below lists what functions the goof needs and what each component hosts.

---

### Bingo Board

- **Needs**: Nothing (static goof)
- **Overlay**: the bingo board grid, marked squares highlighted.
- **Backend**: tracks board state, marks squares when triggered.
- **Control panel**: fill the board, click a square to mark it, reset board button.

### 3 deranged AI play D&D

- **Needs**: LLM (persona generation + live turn-by-turn dialogue/actions), TTS (voice per persona)
- **Overlay**: character portraits, health/stat bars, current line of dialogue as subtitle.
- **Backend**: runs the turn loop — calls the LLM for each AI's action/dialogue, updates stats, triggers TTS per persona.
- **Control panel**: control turns, edit a persona's prompt/stats before and mid-game.

### Chess, but every piece is controlled by a viewer

- **Needs**: Twitch Chat (`!play` entry, moves), TTS (voice assigned viewer's message on their move)
- **Overlay**: the chess board, each piece labeled with its assigned viewer's name.
- **Backend**: chess engine/board state, move validation, random viewer-to-piece assignment, TTS trigger on the assigned viewer's message.
- **Control panel**: volume, reroll assignments, start new game.

### Twitch Chat vs Anyone (e.g. "Can Twitch Chat defeat the smartest AI in Geoguessr?")

- **Needs**: LLM (pick the "top answer" out of chat), Twitch Chat
- **Overlay**: chat's current submitted answer/guess (no Geoguessr in overlay itself)
- **Backend**: collects chat messages while listening, feeds them to the LLM, applies the resulting answer to the game.
- **Control panel**: start/stop listening to chat.
- **Note**: explicitly meant as a reusable template (swap the game, tweak the prompt) — good early primitive candidate.

### 1 guy fights ALL of Twitch Chat (e.g. in TABS)

- **Needs**: LLM (aggregate chat's votes into an action), Twitch Chat
- **Overlay**: the game view plus the randomly chosen chatter's name/avatar.
- **Backend**: collects chat votes, feeds them to the LLM, applies the resulting action; tracks the randomly assigned chatter.
- **Control panel**: reroll the random chatter, start/stop listening to chat.

### Only N people can watch this stream

- **Needs**: Twitch Stats (live viewer count)
- **Overlay**: the curtain graphic.
- **Backend**: watches viewer count against the cap, toggles the curtain.
- **Control panel**: set/adjust the cap number.

---

to be continued
