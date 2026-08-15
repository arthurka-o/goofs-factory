/**
 * The overlay graphics library.
 *
 * It earns its keep twice. For streamers it is visual consistency — someone running three
 * goofs should see one coherent visual system, not three. For us it is codegen reliability:
 * a view assembled from known components is shorter, more likely to typecheck, and far more
 * likely to *look* right than one built from arbitrary markup and ad-hoc CSS. That makes it
 * the single highest-leverage thing available for getting generated views to converge.
 *
 * Same hard rule as every other shared package: nothing in here may name a concept from one
 * specific goof. `Board` and `Cell` are board-shaped-goof vocabulary, not bingo's.
 */
export * from "./tokens";
export * from "./readToken";
export * from "./motion";
export * from "./layout";
export * from "./components";
export type { AudioBridge, SpeechFrame } from "./audio";
export { installAudioBridge, subscribeToSpeaker } from "./audio";
