<!-- Generated from SDK declarations and protocol metadata. -->
# Host contracts
State schema keywords: type, properties, required, additionalProperties, items, enum, const, default, description, title, minimum, maximum, exclusiveMinimum, exclusiveMaximum, minLength, maxLength, nullable
State types: object, array, string, number, integer, boolean, null
Maximum depth 12, properties 128, enum entries 64.
Control kinds: slider, toggle, select, button, text, collection. Maximum controls 64, options 64.
Control ids: at most 64 characters, the first from `abcdefghijklmnopqrstuvwxyz0123456789`, each later one from `abcdefghijklmnopqrstuvwxyz0123456789_`.
```ts
export type StatePatch<S extends JsonObject> = Partial<S> | ((current: Readonly<S>) => Partial<S>);
export interface GoofEventBase { readonly type: string; readonly atMs: number; }
export interface ControlEvent extends GoofEventBase { readonly type: "control"; readonly id: string; readonly value: JsonValue; }
export interface TimerEvent extends GoofEventBase { readonly type: "timer"; /** The id passed to ctx.clock.schedule. */ readonly id: string; }
export interface ChatMessage { readonly id: string; readonly author: string; readonly authorId?: string; readonly body: string; readonly atMs: number; readonly badges?: readonly string[]; readonly isMod?: boolean; readonly isSubscriber?: boolean; readonly subscriptionTier?: 1 | 2 | 3; }
export interface ChatEvent extends GoofEventBase { readonly type: "chat"; readonly message: ChatMessage; }
export type GoofEvent = ControlEvent | TimerEvent | ChatEvent;
export interface ClockBindings { now(): number; /** Schedules a one-shot timer event with this id after delayMs (an integer 1..86400000); the same id replaces its pending timer. */ schedule(id: string, delayMs: number): void; /** Cancels the pending timer with this id; an unknown id is ignored. */ cancel(id: string): void; }
export interface RandomBindings { float(): number; int(maxExclusive: number): number; pick<T>(items: readonly T[]): T; }
export interface AudioPlayRequest { readonly cue: string; readonly volume?: number; readonly loop?: boolean; readonly fadeMs?: number; }
export interface AudioPlayResult { readonly played: boolean; readonly code?: "played" | "blocked" | "denied" | "not_found" | "bad_cue" | "rate_limited" | "unsupported"; }
export interface AudioBindings { play(request: AudioPlayRequest): Promise<AudioPlayResult>; }
export interface GoofContext<S extends JsonObject = JsonObject, C extends JsonObject = JsonObject> { readonly state: Readonly<S>; readonly controls: Readonly<C>; setState(patch: StatePatch<S>): Promise<void>; nextEvent(): Promise<GoofEvent | null>; emit(event: { readonly name: string; readonly payload?: JsonValue }): void; readonly clock: ClockBindings; readonly random: RandomBindings; readonly audio: AudioBindings; }
```
