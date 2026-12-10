import type { PickedId } from "@goofs/types";

/** A group that is always on: the neutral core every goof has. */
export interface AlwaysOn {
  /** The id the runtime knows, or null for a group that is always available. */
  id: null;
  /** The name the streamer reads. */
  name: string;
  /** One line, in the consumer's words. */
  blurb: string;
  /** The mark: the `d` of one 24x24 path, drawn in `currentColor`. */
  icon: string;
  /** True for a group that is always on and cannot be removed. */
  included: true;
}

/** A driver the runtime knows: a goof picks it by this id. */
export interface Pickable {
  id: PickedId;
  name: string;
  blurb: string;
  icon: string;
  included: false;
}

/** One integration the creation screen offers. */
export type Reachable = AlwaysOn | Pickable;

/** The integrations this website offers. The backend validates the ids a goof picks; the names and marks are the site's own content. */
export const INTEGRATIONS: readonly Reachable[] = [
  {
    id: null,
    name: "Chat",
    blurb: "What viewers type in your channel.",
    icon: "M4.5 5.5h15a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H10.5l-3.6 3.2a.55.55 0 0 1-.9-.43V14.5H4.5a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z",
    included: true,
  },
  {
    id: null,
    name: "Text to speech",
    blurb: "Your words, said out loud.",
    icon: "M4 12h.01M8.24 7.76a6 6 0 0 1 0 8.48M11.42 4.58a10.5 10.5 0 0 1 0 14.84",
    included: true,
  },
  {
    id: null,
    name: "AI",
    blurb: "A language model the goof can think with.",
    icon: "M12 4l2.2 5.8L20 12l-5.8 2.2L12 20l-2.2-5.8L4 12l5.8-2.2L12 4z",
    included: true,
  },
  {
    id: null,
    name: "Sound",
    blurb: "Clips your goof can play on stream.",
    icon: "M4.5 9.5h2.7L11.5 6.2v11.6L7.2 14.5H4.5zM15 9.4a3.8 3.8 0 0 1 0 5.2M18 6.8a7.4 7.4 0 0 1 0 10.4",
    included: true,
  },
  {
    id: null,
    name: "Viewer pool",
    blurb: "The viewers who joined this goof.",
    icon: "M9.5 11.4a3.1 3.1 0 1 0 0-6.2 3.1 3.1 0 0 0 0 6.2zM3.2 19.4a6.3 6.3 0 0 1 12.6 0M16.4 11.7a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2zM17 14.6a5.4 5.4 0 0 1 3.8 4.8",
    included: true,
  },
  {
    id: "twitch",
    name: "Twitch",
    blurb: "Your channel: chat, viewers and stream events.",
    icon: "M7.5 8h9a4.5 4.5 0 0 1 4.5 4.5v.5a2.6 2.6 0 0 1-4.4 2.4l-1.2-1.4H8.6l-1.2 1.4A2.6 2.6 0 0 1 3 13v-.5A4.5 4.5 0 0 1 7.5 8zM7.6 11.2v3.2M6 12.8h3.2M15.4 11.8h.01M18 13.8h.01",
    included: false,
  },
];

/** The groups that are always on: the neutral core every goof has. */
export const ALWAYS_ON: readonly AlwaysOn[] = INTEGRATIONS.filter((i) => i.included);

/** The drivers a goof can pick. */
export const PICKABLE: readonly Pickable[] = INTEGRATIONS.filter((i) => !i.included);

/** The pick a streamer who never touches the control gets: every driver that can be picked. */
export const DEFAULT_PICKED: readonly PickedId[] = PICKABLE.map((entry) => entry.id);
