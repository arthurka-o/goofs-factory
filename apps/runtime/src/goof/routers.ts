import type { TwitchSourceRouter } from "@goofs/twitch";
import type { ChatSourceRouter } from "../chatSource/router";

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

/**
 * Dispose one instance's chat and Twitch routers and drop them from their maps.
 *
 * Two callers, two reasons, one teardown:
 *
 * - **`forget`** — the instance is on its way out with its row. The order around this call
 *   is load-bearing: the runtime is stopped and evicted *first*, so nothing writes a
 *   `goof_state_snapshots` row back after the cascade that deletes the row.
 * - **`repin`** — the instance is rebuilt against a new version, and `load()` gives it a
 *   fresh router, so the old one's subscription has to be dropped here or two routers would
 *   answer for one instance.
 *
 * Both routers go, because both hold a subscription on a source that is **shared** with
 * every other instance: the chat source is one cast, the Twitch platform source one
 * connection. A router that is merely forgotten keeps fanning out to a source nobody is
 * listening to any more.
 */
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
