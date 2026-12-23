import { createContext, useCallback, useContext, useSyncExternalStore, type ReactNode } from "react";
import { getStandaloneBridge, type Bridge, type OverlaySnapshot } from "./bridge.js";

export interface OverlayContextValue {
  readonly bridge: Bridge;
  readonly snapshot: OverlaySnapshot;
}

const OverlayContext = createContext<OverlayContextValue | null>(null);

export interface OverlayProviderProps {
  readonly bridge: Bridge;
  readonly children: ReactNode;
}

export function OverlayProvider({ bridge, children }: OverlayProviderProps): ReactNode {
  return <OverlayContext.Provider value={{ bridge, snapshot: bridge.getSnapshot() }}>{children}</OverlayContext.Provider>;
}

/** Subscribes to the bridge of the surrounding provider, or to the standalone bridge. */
export function useOverlay(): OverlayContextValue {
  const context = useContext(OverlayContext);
  const bridge = context?.bridge ?? getStandaloneBridge();
  const subscribe = useCallback(
    (listener: () => void) => bridge.subscribe(listener),
    [bridge],
  );
  const getSnapshot = useCallback(() => bridge.getSnapshot(), [bridge]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { bridge, snapshot };
}
