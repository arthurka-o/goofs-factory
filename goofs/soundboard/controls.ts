import type { ControlDescriptor } from "@goofs/goof-sdk";

/**
 * Twelve pads, each an `audio` control.
 *
 * Twelve because that is a Stream Deck's grid and a soundboard's natural size; the number is
 * not load-bearing, and a description asking for six or twenty-four would generate that
 * instead. The panel puts these on the deck with hotkeys 1–9, so the first nine are one
 * keystroke away while playing.
 *
 * Each pad's assigned clip is its persisted value — nothing here holds a URL. `Pad N` is a
 * placeholder label; a streamer who wants "Airhorn" and "Sad trombone" renames the goof's
 * controls the same way they would any other.
 */
export const PAD_COUNT = 12;

export const controls: ControlDescriptor[] = Array.from(
  { length: PAD_COUNT },
  (_, i): ControlDescriptor => ({
    id: `pad:${i + 1}`,
    kind: "audio",
    label: `Pad ${i + 1}`,
  })
);
