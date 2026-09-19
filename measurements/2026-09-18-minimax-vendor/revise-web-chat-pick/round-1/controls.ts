import type { ControlDescriptor } from "@goofs/goof-sdk";

/**
 * This goof is fully automatic: once started, it counts chat messages and selects
 * one every ten. There is nothing for the streamer to operate.
 */
export const controls: ControlDescriptor[] = [];