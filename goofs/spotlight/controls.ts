import type { ControlDescriptor } from "@goofs/goof-sdk";

/**
 * `viewerImage` and `voiceId` are valued controls, so their values persist on the instance
 * and come back on the next start — which is also how two streamers run this same definition
 * with different voices without any separate config mechanism.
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
  {
    id: "voiceId",
    kind: "text",
    label: "Voice",
    placeholder: "ElevenLabs voice id (blank = instance default)",
    group: "Appearance",
  },
];
