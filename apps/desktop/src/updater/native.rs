use base64::{Engine as _, engine::general_purpose::STANDARD};
use rune_update::{
    config::UpdaterConfig,
    feed::{
        CheckCtx, Feed, FeedOutcome, StaticJsonFeed, allowed_update_url, compare_semver,
        is_loopback_http,
    },
    model::{BuildChannel, PayloadFormat, UpdateError},
    store::FileUpdateStore,
    transport::{HttpRequest, HttpResponse, Transport, TransportError, UreqTransport},
    trust::{SignatureMode, TrustPolicy},
};
use std::{path::Path, sync::Arc};

const APP: &str = "goofs-factory";
const URL: Option<&str> = option_env!("GOOFS_UPDATE_URL");

pub(super) fn config() -> Option<UpdaterConfig> {
    let version = option_env!("GOOFS_UPDATE_VERSION")?;
    let channel = option_env!("GOOFS_UPDATE_CHANNEL")?;
    if !matches!(channel, "beta" | "stable") || !allowed_update_url(URL?) {
        return None;
    }
    compare_semver(version, version)?;
    let key = STANDARD
        .decode(option_env!("GOOFS_UPDATE_KEY")?)
        .ok()?
        .try_into()
        .ok()?;
    let mut config = UpdaterConfig::new("Goofs Factory", version)
        .with_channels(BuildChannel::parse(channel), channel)
        .with_trust(TrustPolicy {
            ed25519_public_keys: vec![key],
            signature_mode: SignatureMode::Required,
            enforce_monotonic_sequence: true,
            ..Default::default()
        });
    config.app_slug = APP.into();
    config.check_interval = std::time::Duration::from_secs(60);
    config.install_on_quit = true;
    config.prewarm = false;
    config.validate().ok()?;
    Some(config)
}

struct DesktopFeed(StaticJsonFeed);

impl Feed for DesktopFeed {
    fn id(&self) -> &str {
        self.0.id()
    }

    fn check(&self, ctx: &CheckCtx<'_>) -> Result<FeedOutcome, UpdateError> {
        let mut outcome = self.0.check(ctx)?;
        if let FeedOutcome::Available(candidate) = &mut outcome {
            let offer = &mut candidate.offer;
            if compare_semver(&offer.version, ctx.current_version)
                != Some(std::cmp::Ordering::Greater)
                || offer.sequence.unwrap_or_default() == 0
            {
                return Err(UpdateError::verification(
                    "Invalid update version or sequence",
                ));
            }
            let payload = offer
                .payload
                .as_mut()
                .ok_or_else(|| UpdateError::verification("Missing update payload"))?;
            #[cfg(windows)]
            let expected = PayloadFormat::RawBinary;
            #[cfg(target_os = "linux")]
            let expected = PayloadFormat::AppImage;
            if payload.format != expected {
                return Err(UpdateError::verification("Unexpected update format"));
            }
            payload.deltas.clear();
        }
        Ok(outcome)
    }
}

// Platform::check flattens typed transport errors to strings on Linux and Windows.
pub(super) const UNREACHABLE: &str = "update_feed_unreachable";

struct DesktopTransport(UreqTransport);

impl Transport for DesktopTransport {
    fn get(&self, request: &HttpRequest) -> Result<HttpResponse, TransportError> {
        if !(request.url.starts_with("https://")
            || URL.is_some_and(is_loopback_http) && is_loopback_http(&request.url))
        {
            return Err(TransportError::Policy("Update requires HTTPS".into()));
        }
        match self.0.get(request) {
            Err(TransportError::Network(_)) if Some(request.url.as_str()) == URL => {
                Err(TransportError::Network(UNREACHABLE.into()))
            }
            result => result,
        }
    }
}

pub(super) fn build(config: UpdaterConfig, profile: &Path) -> Option<Arc<super::Backend>> {
    let exe = std::env::current_exe().ok()?;
    let dir = profile.join("updates").join(&config.feed_channel);
    let store = Arc::new(FileUpdateStore::new(dir.join("state.json")));
    let config = config.with_updates_dir(dir);
    let target = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
    let feed = Arc::new(DesktopFeed(
        StaticJsonFeed::new(URL?)
            .with_expected_identity(APP, "desktop", &config.feed_channel)
            .with_require_rollout_percent(true)
            .with_preferred_targets(vec![target]),
    ));
    let transport = Arc::new(DesktopTransport(UreqTransport::new()));
    #[cfg(target_os = "linux")]
    {
        use rune_update::linux::{InstallKind, Linux, LinuxUpdateConfig};
        std::env::var_os("APPIMAGE")?;
        let linux = Linux::new(
            &exe,
            LinuxUpdateConfig::from_updater(&config),
            feed,
            transport,
            store,
            Arc::new(rune_update::hooks::DefaultHooks),
        )?;
        matches!(linux.install_kind(), InstallKind::AppImageInPlace { .. })
            .then(|| Arc::new(linux) as Arc<super::Backend>)
    }
    #[cfg(windows)]
    {
        // Rune swaps the whole folder. A loose executable in Downloads is not an installation.
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        let product = if config.feed_channel == "beta" {
            "Goofs Factory Beta"
        } else {
            "Goofs Factory"
        };
        let install = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA")?)
            .join("Programs")
            .join(product);
        let app = install.join("app");
        if !install.join("Uninstall.exe").is_file()
            || app.symlink_metadata().ok()?.file_attributes() & REPARSE_POINT != 0
            || exe.canonicalize().ok()? != app.join("goofs-factory.exe").canonicalize().ok()?
        {
            return None;
        }
        rune_update::windows::WindowsPlatform::build(
            &exe,
            config,
            feed,
            transport,
            Some(store),
            None,
            Default::default(),
        )
    }
}

pub(super) fn apply(_config: UpdaterConfig) {
    #[cfg(target_os = "linux")]
    rune_update::linux::run_if_asked_with_config(
        || None,
        &rune_update::linux::LinuxUpdateConfig::from_updater(&_config),
    );
    #[cfg(windows)]
    rune_update::windows::run_if_asked_with(Default::default);
}
