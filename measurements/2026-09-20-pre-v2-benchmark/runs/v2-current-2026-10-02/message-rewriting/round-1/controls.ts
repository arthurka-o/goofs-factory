import type { ControlDescriptor } from "@goofs/goof-sdk";

/**
 * A `voice` select control so the streamer picks the voice the `"pirate"` alias binds to
 * through the panel — the same mechanism every voice-driven goof uses. The goof itself never
 * names a TTS vendor, and the streamer's choice persists on the instance so it survives a
 * restart.
 *
 * `clear` empties the overlay; it is grouped so the streamer finds it on the desk rather than
 * in the rail.
 */
export const controls: ControlDescriptor[] = [
  { id: "clear", kind: "button", label: "Clear chat log", variant: "danger", group: "Controls" },
  {
    id: "voice",
    kind: "select",
    label: "Pirate voice",
    options: [
      { value: "pirate", label: "Pirate (default)" },
      { value: "gruff", label: "Gruff" },
      { value: "cheery", label: "Cheery" },
    ],
    defaultValue: "pirate",
  },
];