import type { ControlDescriptor } from "@goofs/goof-sdk";

/** An audio pad's clip comes from its persisted value; the descriptor holds no URL. */
export const PAD_COUNT = 12;

export const controls: ControlDescriptor[] = Array.from(
  { length: PAD_COUNT },
  (_, i): ControlDescriptor => ({
    id: `pad:${i + 1}`,
    kind: "audio",
    label: `Pad ${i + 1}`,
  })
);
