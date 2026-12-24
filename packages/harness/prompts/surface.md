<!-- Generated from SDK declarations and protocol metadata. -->
# Host contracts
State schema keywords: type, properties, required, additionalProperties, items, enum, const, default, description, title, minimum, maximum, exclusiveMinimum, exclusiveMaximum, minLength, maxLength, nullable
State types: object, array, string, number, integer, boolean, null
Maximum depth 12, properties 128, enum entries 64.
Control kinds: slider, toggle, select, button, text, collection. Maximum controls 64, options 64.
Control ids: at most 64 characters, the first from `abcdefghijklmnopqrstuvwxyz0123456789`, each later one from `abcdefghijklmnopqrstuvwxyz0123456789_`.
Use authorId for viewer identity when present. Role badges and subscription are independent.
Treat an absent subscriptionTier as unknown, even for subscribers. A first message may precede tier lookup.
```ts
export type StatePatch<S extends JsonObject> = Partial<S> | ((current: Readonly<S>) => Partial<S>);
export interface GoofEventBase { readonly type: string; readonly atMs: number; }
export interface ChatMessage { readonly id: string; readonly author: string; readonly authorId?: string; readonly body: string; readonly atMs: number; readonly badges?: readonly string[]; readonly isMod?: boolean; readonly isSubscriber?: boolean; readonly subscriptionTier?: 1 | 2 | 3; }
export interface ChatEvent extends GoofEventBase { readonly type: "chat"; readonly message: ChatMessage; }
export interface ControlEvent extends GoofEventBase { readonly type: "control"; readonly id: string; readonly value: JsonValue; }
export interface TimerEvent extends GoofEventBase { readonly type: "timer"; /** The id passed to ctx.clock.schedule. */ readonly id: string; }
export interface TickEvent extends GoofEventBase { readonly type: "tick"; }
export interface SceneEvent extends GoofEventBase { readonly type: "scene"; readonly sceneId: string; readonly generation: number; }
export interface GoofCustomEvent extends GoofEventBase { readonly type: "custom"; readonly name: string; readonly payload?: JsonValue; }
export type GoofEvent = ChatEvent | ControlEvent | TimerEvent | TickEvent | SceneEvent | GoofCustomEvent;
export interface ClockBindings { now(): number; /** Schedules a one-shot timer event with this id after delayMs (an integer 1..86400000); the same id replaces its pending timer. */ schedule(id: string, delayMs: number): void; /** Cancels the pending timer with this id; an unknown id is ignored. */ cancel(id: string): void; }
export interface RandomBindings { float(): number; int(maxExclusive: number): number; pick<T>(items: readonly T[]): T; }
export interface ChatSendRequest { readonly body: string; readonly replyTo?: string; }
export interface ChatSendResult { readonly sent: boolean; readonly messageId?: string; }
export interface ChatBindings { send(request: ChatSendRequest): Promise<ChatSendResult>; }
export interface TwitchChatReadOptions { readonly limit?: number; readonly cursor?: string; }
export interface TwitchChatReadResult { readonly messages: readonly ChatMessage[]; readonly cursor?: string; }
export interface TwitchStreamState { readonly online: boolean; readonly title?: string; readonly viewers?: number; readonly startedAtMs?: number; }
export type TwitchRedemptionPayload = { readonly id: string; readonly redemptionId: string; readonly userId: string; readonly userName: string; readonly userInput: string; readonly rewardId: string; readonly reward: string; readonly atMs: number; };
export type TwitchPollPayload = { readonly id: string; readonly pollId: string; readonly title: string; readonly status: "begin" | "progress" | "end"; readonly endStatus: string | null; readonly choices: string[]; readonly choiceResults: { id: string; title: string; votes: number; channelPointsVotes: number; }[]; readonly totalVotes: number; readonly atMs: number; };
export type TwitchPredictionPayload = { readonly id: string; readonly predictionId: string; readonly title: string; readonly status: "begin" | "progress" | "lock" | "end"; readonly endStatus: string | null; readonly outcomes: string[]; readonly outcomeResults: { id: string; title: string; users: number; channelPoints: number; color: string; }[]; readonly winningOutcomeId: string | null; readonly atMs: number; };
type TwitchActivity = { redemption: TwitchRedemptionPayload; poll: TwitchPollPayload; prediction: TwitchPredictionPayload; };
export type TwitchEventKind = | "subscription" | "resubscription" | "raid" | "redemption" | "cheer" | "follow" | "gift" | "stream.online" | "stream.offline" | "poll" | "prediction";
export interface TwitchEvent { readonly id: string; readonly kind: TwitchEventKind; readonly userId?: string; readonly userName?: string; readonly amount?: number; readonly atMs: number; readonly payload?: JsonValue; }
export interface TwitchPollInput { readonly action?: "create" | "end" | "read" | string; readonly pollId?: string; readonly status?: "terminated" | "archived" | string; readonly title?: string; readonly options?: readonly string[]; readonly durationSeconds?: number; }
export interface TwitchPollResult { readonly id?: string; readonly state?: "open" | "closed" | "archived"; readonly status?: string; readonly polls?: readonly JsonValue[]; }
export interface TwitchPredictionInput { readonly action?: "create" | "lock" | "resolve" | "cancel" | "read" | string; readonly predictionId?: string; readonly status?: "locked" | "resolved" | "canceled" | string; readonly winningOutcomeId?: string; readonly question?: string; readonly title?: string; readonly outcomes?: readonly string[]; readonly windowSeconds?: number; }
export interface TwitchPredictionResult { readonly id?: string; readonly state?: "open" | "locked" | "closed"; readonly status?: string; readonly winningOutcomeId?: string | null; readonly outcomes?: readonly { id: string; title: string }[]; readonly predictions?: readonly JsonValue[]; }
export interface TwitchPointsInput { readonly action?: | "rewards" | "update_reward" | "redemptions" | "fulfill" | "cancel" | string; readonly rewardId?: string; readonly redemptionIds?: readonly string[]; readonly title?: string; readonly prompt?: string; readonly cost?: number; readonly isEnabled?: boolean; readonly isPaused?: boolean; readonly status?: string; readonly fulfill?: boolean; readonly patch?: JsonObject; readonly userId?: string; readonly amount?: number; readonly reason?: string; }
export interface TwitchPointsResult { readonly rewards?: readonly JsonValue[]; readonly redemptions?: readonly JsonValue[]; readonly reward?: JsonValue; readonly resolved?: number; readonly fulfilled?: boolean; readonly status?: string; readonly granted?: boolean; readonly balance?: number; }
export interface TwitchBindings { readonly chat: { read(options?: TwitchChatReadOptions): Promise<TwitchChatReadResult>; send(request: ChatSendRequest): Promise<ChatSendResult>; }; readonly stream: { read(): Promise<TwitchStreamState>; }; readonly events: { read<K extends keyof TwitchActivity>(kind: K): Promise<readonly (TwitchEvent & { readonly kind: K; readonly payload: TwitchActivity[K]; })[]>; read(kind?: TwitchEventKind): Promise<readonly TwitchEvent[]>; }; readonly poll: { manage(input: TwitchPollInput): Promise<TwitchPollResult>; }; readonly prediction: { manage(input: TwitchPredictionInput): Promise<TwitchPredictionResult>; }; readonly points: { manage(input: TwitchPointsInput): Promise<TwitchPointsResult>; }; }
export interface LlmCompleteRequest { readonly prompt: string; readonly system?: string; readonly model?: string; readonly maxTokens?: number; readonly temperature?: number; }
export interface LlmUsage { readonly promptTokens: number; readonly completionTokens: number; }
export interface LlmCompleteResult { readonly text: string; readonly finishReason: "stop" | "length" | "error"; readonly usage?: LlmUsage; }
export interface LlmBindings { complete(request: LlmCompleteRequest): Promise<LlmCompleteResult>; }
export interface TtsSpeakRequest { readonly text: string; readonly voice?: string; readonly rate?: number; readonly pitch?: number; }
export interface TtsSpeakResult { readonly spoken: boolean; readonly clipId?: string; readonly durationMs?: number; }
export interface TtsBindings { speak(request: TtsSpeakRequest): Promise<TtsSpeakResult>; }
export interface ObsStateSnapshot { readonly connected: boolean; readonly scene?: string; readonly scenes: readonly string[]; readonly inputs: readonly string[]; }
export interface ObsSceneSwitchRequest { readonly scene: string; }
export interface ObsWriteResult { readonly ok: boolean; }
export interface ObsInputWriteRequest { readonly input: string; readonly value: JsonValue; }
export interface ObsFilterWriteRequest { readonly filter: string; readonly value: JsonValue; }
export interface ObsBindings { readonly state: { read(): Promise<ObsStateSnapshot>; }; readonly scene: { switch(request: ObsSceneSwitchRequest): Promise<ObsWriteResult>; }; readonly input: { write(request: ObsInputWriteRequest): Promise<ObsWriteResult>; }; readonly filter: { write(request: ObsFilterWriteRequest): Promise<ObsWriteResult>; }; stopStream(): Promise<ObsWriteResult>; }
export interface SceneDrawRequest { readonly sceneId: string; readonly spec: HostSceneSpec | SceneSpec; readonly generation?: number; }
export interface SceneDrawResult { readonly accepted: boolean; readonly generation: number; }
export interface SceneEmitRequest { readonly sceneId: string; readonly command: SceneCommand; }
export interface SceneEmitResult { readonly accepted: boolean; }
export interface SceneBindings { draw(spec: SceneDrawRequest): Promise<SceneDrawResult>; emit(command: SceneEmitRequest): Promise<SceneEmitResult>; batch(sceneId: string, bytes: Uint8Array): Promise<SceneEmitResult>; }
export interface AudioPlayRequest { readonly cue: string; readonly volume?: number; readonly loop?: boolean; readonly fadeMs?: number; }
export interface AudioPlayResult { readonly played: boolean; readonly code?: "played" | "blocked" | "denied" | "not_found" | "bad_cue" | "rate_limited" | "unsupported"; }
export interface AudioBindings { play(request: AudioPlayRequest): Promise<AudioPlayResult>; }
export interface GoofContext<S extends JsonObject = JsonObject, C extends JsonObject = JsonObject> { readonly state: Readonly<S>; readonly controls: Readonly<C>; setState(patch: StatePatch<S>): Promise<void>; /** Pulls the next bounded host event, or null when the stream ended. */ nextEvent(): Promise<GoofEvent | null>; /** Emits a host-visible custom event. */ emit(event: { readonly name: string; readonly payload?: JsonValue }): void; /** Asks the host for a permission decision. The host gate stays authoritative. */ requestPermission(request: PermissionRequest): Promise<boolean>; readonly clock: ClockBindings; readonly random: RandomBindings; readonly chat: ChatBindings; readonly twitch: TwitchBindings; readonly llm: LlmBindings; readonly tts: TtsBindings; readonly obs: ObsBindings; readonly scene: SceneBindings; readonly audio: AudioBindings; readonly integration: IntegrationId; }
```
