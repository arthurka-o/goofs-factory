import type { ControlDescriptor } from "@goofs/goof-sdk";

export const controls: ControlDescriptor[] = [
  { id: "reroll", kind: "button", label: "Reroll viewer" },
  { id: "clear", kind: "button", label: "Clear spotlight", variant: "danger" },
  {
    id: "viewerImage",
    kind: "image",
    label: "Viewer image",
    group: "Appearance",
  },
  /** The goof fires the fanfare itself from the reroll handler, so the manifest must carry `audio` even though the streamer only presses it to assign and preview a clip. */
  { id: "fanfare", kind: "audio", label: "Pick fanfare" },
];
