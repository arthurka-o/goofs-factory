//! Outward integrations: Twitch, OBS, text to speech, models, usage accounting and
//! secrets. Every integration talks to its vendor from Rust.

pub mod keychain;
pub mod llm;
pub mod local_tts;
pub mod obs;
pub mod obs_local;
pub mod server;
pub mod support;
pub mod tts;
pub mod twitch;
pub mod usage;

/// Default direct vendor of the model card and the BYOK call path.
pub const DEFAULT_LLM_VENDOR: &str = "minimax";
/// Default vendor of the speech card and the runtime call path.
pub const DEFAULT_TTS_VENDOR: &str = "elevenlabs";
/// Default BYOK account label shared by the settings UI and the call path.
pub const DEFAULT_BYOK_ACCOUNT: &str = "local";

pub use keychain::{
    FileSecretStore, KeychainSecretStore, MemorySecretStore, SecretStore, SecretStoreError,
    read_json, secret_key, validate_secret_key, write_json,
};
pub use llm::{
    ByokLlmConfig, FakeLlmClient, LlmBackend, LlmClient, LlmConfig, LlmConversation, LlmError,
    LlmMessage, LlmProvider, LlmRequest, LlmResponse, LlmRole, LlmService, LlmTool, LlmToolCall,
    LlmVendor, ManagedLlmConfig, default_model_for, extract_json,
};
pub use local_tts::{TtsInstall, TtsModelSpec};
pub use obs::{
    DEFAULT_OBS_URL, FakeObsClient, ObsClient, ObsConfig, ObsConfirmHook, ObsError, ObsEvent,
    ObsEventHook, ObsJournalHook, ObsRequest, ObsResult, ObsRevertJournal, ObsState,
    ObsWebSocketClient, ObsWrite, ObsWriteMode, auth_string,
};
pub use server::{
    ACCOUNT_SETTING, AccountMeta, AccountStatus, DEFAULT_SERVER_URL, SERVER_MODE_MANAGED,
    SERVER_MODE_SELF_HOSTED, SERVER_MODE_SETTING, SERVER_URL_ENV, SERVER_URL_SETTING,
    ServerAuthorization, ServerClient, ServerError, UPDATE_MANIFEST_SETTING, UPDATE_PUBKEY_ENV,
    UPDATE_PUBKEY_FILE, UPDATE_SEQUENCE_PREFIX, verify_update_manifest,
};
pub use support::{
    Background, RateLimiter, RecentIds, StopSignal, http_client, is_loopback_url, join_url, now_ms,
    run_blocking, spawn_background, url_host, url_scheme,
};
pub use tts::{
    FakeTtsClient, GatewayTtsConfig, TtsAudio, TtsBackend, TtsClient, TtsCompleteHook, TtsConfig,
    TtsError, TtsOutcome, TtsPlayback, TtsQueue, TtsService, TtsVendor, TtsVendorKind, TtsVoiceMap,
    VendorTtsConfig,
};
pub use twitch::{
    DEFAULT_HELIX_URL, DEFAULT_OAUTH_URL, DEFAULT_TWITCH_CLIENT_ID, DeviceAuthorization,
    EVENTSUB_URL, FakeTwitchClient, HelixClient, LoopbackAuthorization, PkcePair,
    TWITCH_CLIENT_ID_ENV, TwitchClient, TwitchConfig, TwitchError, TwitchEvent, TwitchEventKind,
    TwitchEventSink, TwitchEventSub, TwitchMetadataHook, TwitchOAuth, TwitchService, TwitchStatus,
    TwitchToken, TwitchTokenMetadata, TwitchTokenStore, all_scopes, deterministic_event,
    normalize_event, scopes_for_binding,
};
pub use usage::{
    FakeUsageAdapter, FakeVendorUsageClient, FileUsageSink, HttpVendorUsageClient,
    LocalUsageCounter, MemoryUsageSink, PersistedUsageCounter, Reservation, StorageUsageSink,
    UsageAdapter, UsageBudget, UsageCredential, UsageEntry, UsageError, UsageEstimate, UsageKind,
    UsageLedger, UsageReport, UsageSink, UsageSnapshot, UsageSource, UsageWindow,
    VendorUsageClient, VendorUsageReader, VendorUsageReport, count_chars, estimate_tokens,
};
