import type { TwitchSourceRouter } from "@goofs/twitch";
import type { ChatSourceRouter } from "../chat/router";

/**
 * The two router maps every loaded instance has: one chat router and one Twitch platform
 * router, both keyed by instance id.
 */
export interface RouterMaps {
  /** One chat router per loaded instance, wired to the source its `chatMode` names. */
  routers: Map<string, ChatSourceRouter>;
  /** The same, one namespace over: one Twitch platform router per loaded instance. */
  twitchRouters: Map<string, TwitchSourceRouter>;
}

/** The forget path must stop and evict the runtime first, or it writes a goof_state_snapshots row back after the row is deleted. */
export function disposeInstanceRouters(instanceId: string, maps: RouterMaps): void {
  maps.routers.get(instanceId)?.dispose();
  maps.routers.delete(instanceId);
  maps.twitchRouters.get(instanceId)?.dispose();
  maps.twitchRouters.delete(instanceId);
}

/**
 * Dispose every router in both maps and empty them — the shutdown path, where the whole
 * process is going away and no router may be left subscribed to a shared source.
 */
export function disposeAllRouters(maps: RouterMaps): void {
  for (const router of maps.routers.values()) router.dispose();
  maps.routers.clear();
  for (const router of maps.twitchRouters.values()) router.dispose();
  maps.twitchRouters.clear();
}
