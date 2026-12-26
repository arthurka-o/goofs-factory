//! Closed vocabulary for automatic reports. Persist the variants, never the displayed detail.
use crate::goofs::error::Cause;
use serde::{Deserialize, Serialize};

macro_rules! operations {
    ($($name:ident => $title:literal),+ $(,)?) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "snake_case")]
        pub(crate) enum Operation { $($name),+ }

        impl Operation {
            pub(crate) fn title(self) -> &'static str {
                match self { $(Self::$name => $title),+ }
            }
        }
    };
}

operations! {
    SampleAudio => "Clip unavailable",
    MediaLibrary => "Media library",
    ResetSetup => "Could not reset settings",
    CheckSetupVersion => "Reopen Configure",
    SaveSetup => "Settings not saved",
    LiveControl => "Control refused",
    LoadSetup => "Could not check settings",
    ImportMedia => "Media not assigned",
    AssignMedia => "Setting not saved",
    DecideObsWrite => "The OBS decision failed",
    RunAction => "The action was refused",
    FindVoice => "Unknown TTS model",
    InstallVoice => "The TTS model was not installed",
    CheckVoice => "The TTS model is not installed",
    SelectVoice => "The TTS model was not selected",
    SetShortcut => "The shortcut is invalid",
    SaveSetting => "The setting was not stored",
    CopyGoof => "The goof was not copied",
    StartCreation => "The goof could not start",
    StartRevision => "The change could not start",
    RefineContract => "Could not apply your feedback",
    ApproveContract => "The contract was not approved",
    NarrowContract => "The narrower request was not used",
    CancelJob => "The job was not cancelled",
    ResumeJob => "The job was not resumed",
    CreateInstance => "The goof could not be instantiated",
    StartInstance => "The goof did not start",
    StopInstance => "The goof did not stop",
    ArmStop => "The stream stop was not armed",
    DisarmStop => "The stream stop was not disarmed",
    Rehearse => "Could not start rehearsal",
    PlaceOverlay => "Could not finish OBS placement",
    OpenWorkspace => "The workspace is unavailable",
    FindGoof => "The goof is gone",
    LoadGoof => "The goof did not load",
    ValidateGoof => "The goof is not valid",
    DecideApproval => "The decision failed",
    DecideCodemode => "The codemode decision failed",
    CancelCodemode => "The codemode was not cancelled",
    CheckKey => "The key is empty",
    SaveKey => "The key was not stored",
    SaveObsUrl => "The OBS URL was not stored",
    SaveObsMode => "The OBS write mode was not stored",
    SaveObsPassword => "The OBS password was not stored",
    DetectObs => "OBS detection failed",
    EnableObs => "Enabling the OBS WebSocket server failed",
    OpenObs => "OBS was not opened",
    RestartObs => "OBS was not restarted",
    ResetObs => "The OBS state was not reset",
    ConnectTwitch => "Twitch cannot start",
    RequestDeviceCode => "Twitch refused the device code",
    PollTwitch => "Twitch cannot poll",
    AuthorizeTwitch => "Twitch refused the code",
    CheckTwitchAuthorization => "Twitch refused the authorization",
    ExchangeTwitchCode => "Twitch cannot exchange the code",
    SaveToken => "The token was not stored",
    SaveTokenMetadata => "The token metadata was not stored",
    ConnectTwitchLive => "Twitch token stored but the live connection failed",
    DisconnectTwitch => "Twitch was not disconnected",
    BeginSignIn => "The server sign-in could not start",
    SignIn => "The server refused the sign-in",
    CheckAccount => "The account is not connected",
    RefreshAccount => "The account could not be refreshed",
    SignOut => "Sign out failed",
    SyncLibrary => "The library sync failed",
    PrepareExport => "The export directory failed",
    WriteExport => "The export was not written",
    ExportGoof => "The goof was not exported",
    ForkGoof => "The goof was not forked",
    DeleteGoof => "The goof was not deleted",
    RenameGoof => "The goof was not renamed",
    ReadPackage => "The package could not be read",
    StagePackage => "The package was not staged",
    CheckImportDecision => "Unknown import decision",
    InstallImport => "The import was not installed",
    StageCurated => "The curated goof was not staged",
    AcceptCandidate => "The candidate was not accepted",
    RejectCandidate => "The candidate was not rejected",
    LoadPreview => "The preview could not be loaded",
    FindCandidate => "The candidate is gone",
    FindScreenshot => "The preview has no screenshot",
    WriteScreenshot => "The preview screenshot could not be written",
    InstallExtension => "The extension was not installed",
    ReloadExtension => "The extension was not reloaded",
    DecideExtension => "The extension decision failed",
    RotateCapability => "The capability was not rotated",
    CreateGoof => "Creation failed",
    ReviseGoof => "Revision failed",
}

macro_rules! messages {
    ($($name:ident => $text:literal),+ $(,)?) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "snake_case")]
        pub(crate) enum Message { $($name),+ }

        impl Message {
            fn approved(input: &str) -> Option<Self> {
                match input { $($text => Some(Self::$name),)+ _ => None }
            }
            pub(super) fn text(self) -> &'static str {
                match self { $(Self::$name => $text),+ }
            }
        }
    };
}

messages! {
    RegularFile => "Choose a regular file on this computer.",
    ReadableFile => "Choose a readable file up to 8 MiB.",
    AudioFormat => "Choose a mono or stereo MP3 or 16-bit PCM WAV that fits in 8 MiB after decoding.",
    ImageFormat => "Choose a static PNG or JPEG up to 4096 × 4096 pixels.",
    ConvertedFile => "The converted file exceeds 8 MiB.",
    SlotType => "Choose an audio or image slot.",
    MatchingFile => "Choose a matching file from the media library.",
    ReadLibrary => "Could not read the media library.",
    InvalidEntry => "Invalid media library entry.",
    LibraryFull => "The local media library is full (64 files or 128 MiB).",
    MissingEntry => "This file is no longer in the library.",
    SelectSlot => "Select a slot first.",
    SelectBundledSlot => "Select a bundled slot first.",
    SelectionChanged => "The selected version changed.",
    CheckInstalled => "Check the installed goof before running it.",
    LogicChanged => "The checked logic changed.",
    MissingLogic => "Missing checked logic.",
    DuplicateCommand => "Choose a different command for each chat trigger.",
    ReopenVersion => "Reopen setup for this version.",
    ReopenCurrent => "Reopen setup for the current version.",
    ReopenGoof => "The goof changed. Reopen Configure.",
    ReopenConfigure => "Reopen Configure.",
    ServerRejected => "the server rejected the session",
    TwitchOffline => "twitch is not connected",
    TwitchLimited => "twitch rate limited",
    ObsOffline => "obs is offline",
    ObsReadOnly => "obs write is not allowed in the current write mode",
    PanelCompile => "the panel did not compile",
    SidecarOutput => "the sidecar has no stdout",
    SidecarInput => "the sidecar has no stdin",
    SidecarClosed => "the sidecar closed its output",
    SidecarStopped => "the sidecar stopped reading",
    DatabaseLocked => "storage database error: database is locked",
}
impl Message {
    fn cause(self) -> Option<Cause> {
        match self {
            Self::CheckInstalled => Some(Cause::InstalledGoofFailedChecks),
            Self::MissingLogic => Some(Cause::MissingCheckedLogic),
            Self::DuplicateCommand => Some(Cause::DuplicateChatTrigger),
            Self::SelectSlot | Self::SelectBundledSlot | Self::MatchingFile | Self::SlotType => {
                Some(Cause::InvalidSlot)
            }
            Self::SelectionChanged
            | Self::ReopenVersion
            | Self::ReopenConfigure
            | Self::ReopenCurrent
            | Self::ReopenGoof => Some(Cause::SetupVersionChanged),
            Self::ReadLibrary | Self::InvalidEntry => Some(Cause::InvalidLibrary),
            Self::LibraryFull => Some(Cause::LibraryFull),
            Self::DatabaseLocked => Some(Cause::DatabaseLocked),
            _ => None,
        }
    }
}

impl Cause {
    fn classify(tag: &str) -> Option<Self> {
        match tag {
            "budget_exceeded" | "quota_exceeded" => Some(Self::BudgetExceeded),
            "verification_failed" => Some(Self::VerificationFailed),
            "sidecar_timeout" | "timeout" => Some(Self::RequestTimedOut),
            "unauthorized" | "denied" | "forbidden" => Some(Self::AccessDenied),
            "not_configured" => Some(Self::NotConfigured),
            "invalid_response" => Some(Self::InvalidResponse),
            "unavailable" | "sidecar_unavailable" => Some(Self::ServiceUnavailable),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Step {
    Dashboard,
    Library,
    Workbench,
    Studio,
    Settings,
    LoadSetup,
    SaveSetup,
    ImportImage,
    ImportAudio,
    Rehearse,
    StartGoof,
    Create,
    Revise,
    Review,
    Build,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Failure {
    pub operation: Operation,
    pub origin: Option<String>,
    pub message: Option<Message>,
    pub cause: Option<Cause>,
    pub retryable: Option<bool>,
}

impl Failure {
    pub(crate) fn new(operation: Operation, tag: &str, detail: &str) -> Self {
        let message = Message::approved(detail);
        Self {
            operation,
            message,
            origin: None,
            retryable: None,
            cause: message
                .and_then(Message::cause)
                .or_else(|| Cause::classify(tag)),
        }
    }

    pub(crate) fn from_error(operation: Operation, error: &crate::goofs::error::GoofError) -> Self {
        let mut failure = Self::new(operation, &error.tag, &error.message);
        failure.cause = error.cause.or(failure.cause);
        failure.retryable = Some(error.retryable);
        failure.origin = error.origin.map(|at| super::site_id(at.file(), at.line()));
        failure
    }
}

pub(super) fn label(value: impl Serialize) -> String {
    serde_json::to_value(value)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default()
}
