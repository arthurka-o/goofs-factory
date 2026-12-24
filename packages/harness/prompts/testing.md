<!-- Generated from SDK declarations and protocol metadata. -->
# Scenario and event types

Control ids: at most 64 characters, the first from `abcdefghijklmnopqrstuvwxyz0123456789`, each later one from `abcdefghijklmnopqrstuvwxyz0123456789_`.

```ts
export interface GoofEventBase { readonly type: string; readonly atMs: number; }
export interface ChatMessage { readonly id: string; readonly author: string; readonly authorId?: string; readonly body: string; readonly atMs: number; readonly badges?: readonly string[]; readonly isMod?: boolean; readonly isSubscriber?: boolean; readonly subscriptionTier?: 1 | 2 | 3; }
export interface ChatEvent extends GoofEventBase { readonly type: "chat"; readonly message: ChatMessage; }
export interface ControlEvent extends GoofEventBase { readonly type: "control"; readonly id: string; readonly value: JsonValue; }
export interface TimerEvent extends GoofEventBase { readonly type: "timer"; /** The id passed to ctx.clock.schedule. */ readonly id: string; }
export interface TickEvent extends GoofEventBase { readonly type: "tick"; }
export interface SceneEvent extends GoofEventBase { readonly type: "scene"; readonly sceneId: string; readonly generation: number; }
export interface GoofCustomEvent extends GoofEventBase { readonly type: "custom"; readonly name: string; readonly payload?: JsonValue; }
export type GoofEvent = ChatEvent | ControlEvent | TimerEvent | TickEvent | SceneEvent | GoofCustomEvent;
export interface Expectation { readonly path: string; readonly equals?: JsonValue; readonly exists?: boolean; readonly gt?: number; readonly lt?: number; }
export interface ScenarioStep { /** Advances the simulated clock to this time, running every timer deadline in order first. */ readonly atMs?: number; readonly event?: GoofEvent; readonly expect?: readonly Expectation[]; /** A rendered text cue in this step. Color is #RRGGBB; pop means a scale entrance. */ readonly visual?: { readonly text: string; readonly color?: string; readonly bar?: boolean; readonly pop?: boolean; readonly large?: boolean }; }
export interface Scenario { readonly id: string; readonly description?: string; readonly seed?: number; readonly steps: readonly ScenarioStep[]; }
```
