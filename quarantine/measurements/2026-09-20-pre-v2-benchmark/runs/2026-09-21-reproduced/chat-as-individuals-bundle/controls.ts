import type { ControlDescriptor } from "@goofs/goof-sdk";

/**
 * `round` is grouped because it *operates* the goof — pressing it runs a fight — rather
 * than configuring it. The panel puts grouped controls on the desk next to the action.
 *
 * No voice or speaker control here. The voice the "announcer" alias maps to is bound
 * once in the platform section and outlives this bundle; a goof publishing its own
 * voice picker would be publishing a vendor's vocabulary.
 */
export const controls: ControlDescriptor[] = [
  { id: "round", kind: "button", label: "Run round", group: "Brawl" },
];