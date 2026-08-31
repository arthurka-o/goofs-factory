import type { ControlDescriptor } from "@goofs/goof-sdk";

/**
 * `viewerImage` is a valued control, so its value persists on the instance and comes back on
 * the next start — which is also how two streamers run this same definition with different
 * pictures without any separate config mechanism.
 *
 * There is deliberately no voice control here. Audio is the platform's end to end, so which
 * voice the `"spotlight"` alias maps to is bound in the panel's platform section and outlives
 * any change of TTS provider. A goof publishing its own voice picker would be publishing a
 * vendor's vocabulary.
 */
export const controls: ControlDescriptor[] = [
  { id: "reroll", kind: "button", label: "Reroll viewer" },
  { id: "clear", kind: "button", label: "Clear spotlight", variant: "danger" },
  {
    id: "viewerImage",
    kind: "image",
    label: "Viewer image",
    group: "Appearance",
  },
  /**
   * The fanfare the goof plays when a new viewer is picked. It is a normal `audio` control —
   * pressable, so the streamer assigns and previews a clip the same way they would a soundboard
   * pad — but the goof also fires it itself from the reroll handler, which is why the manifest
   * carries `audio`.
   */
  { id: "fanfare", kind: "audio", label: "Pick fanfare" },
];
