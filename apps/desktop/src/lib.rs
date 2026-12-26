//! The Goofs Factory desktop app. One process holds the local overlay server, the SQLite storage, the goof runner
//! and the in-app agent sessions. The native window is an optional layer on top.
#![recursion_limit = "512"]

pub mod agent;
pub mod build_info;
pub mod cli;
pub mod contract;
pub mod core;
pub mod creation;
pub mod desktop;
#[path = "../../diagnostics.rs"]
pub mod diagnostics;
pub mod goofs;
pub mod instances;
#[allow(clippy::disallowed_types)]
pub mod integrations;
pub mod model_broker;
pub mod opencode_session;
#[allow(clippy::disallowed_types)]
pub mod overlay;
pub mod runner;
#[allow(unsafe_code, clippy::disallowed_types)]
pub mod sidecar;
#[allow(clippy::disallowed_types)]
pub mod storage;

#[cfg(feature = "rune-ui")]
pub mod rune_ui;
#[cfg(feature = "rune-ui")]
pub mod telemetry;
#[cfg(feature = "rune-ui")]
pub mod updater;

#[cfg(feature = "test-tooling")]
pub mod test_rpc;

use anyhow::Result;

pub use cli::{Cli, CliError};
pub use core::{AppCore, AppState, CoreOptions, RunMode};
pub use overlay::{OverlayBus, OverlayServer, OverlayState, TicketSigner};
pub use storage::Storage;

#[cfg(feature = "rune-ui")]
fn claim_native_window(cli: &Cli) -> Result<bool> {
    let root = core::profile_root(cli.profile.as_deref())?;
    if !cli.reopen {
        std::fs::create_dir_all(&root)?;
    }
    let path = match root.canonicalize() {
        Err(error) if cli.reopen && error.kind() == std::io::ErrorKind::NotFound => {
            anyhow::bail!("no running window to reopen");
        }
        result => result?,
    };
    let hash = contract::fingerprint_bytes(path.as_os_str().as_encoded_bytes());
    // Keep the socket name short and make aliases of a profile reach the same window.
    Ok(rune::single_instance(&format!("eu.goofs.p{}", &hash[..16])))
}

/// Starts the app and runs it until the process stops.
pub async fn run(cli: Cli) -> Result<()> {
    if cli.check_overlay {
        let paths = core::ProfilePaths::resolve(cli.profile.as_deref(), cli.test_mode)?;
        goofs::preview::check_ready(&paths.resources, &Default::default())?;
        println!("Overlay check passed");
        return Ok(());
    }
    #[cfg(feature = "rune-ui")]
    if !cli.headless && !cli.test_rpc {
        if !claim_native_window(&cli)? {
            return Ok(());
        }
        if cli.reopen {
            rune::release_instance();
        }
    }
    anyhow::ensure!(!cli.reopen, "no running window to reopen");
    let mode = RunMode {
        headless: cli.headless,
        live: cli.live,
        test_mode: cli.test_mode,
    };
    let options = CoreOptions {
        profile: cli.profile.clone(),
        mode,
        requested_port: cli.port,
    };
    let core = AppCore::initialize(&options)?;
    let state = AppState::try_new(core)?;
    let overlay_state = state.overlay_state();
    let requested_port = cli.port.unwrap_or_else(|| state.core().config().port);
    let server = OverlayServer::bind(overlay_state, requested_port).await?;
    let port = server.port();
    let handle = server.spawn();

    if cli.print_url || cli.test_rpc {
        println!("{}", ready_line(port));
    }

    #[cfg(feature = "test-tooling")]
    if cli.test_rpc {
        let registry = test_rpc::default_registry(state.clone());
        let outcome = test_rpc::run(state.clone(), registry).await;
        handle.stop().await;
        outcome?;
        return Ok(());
    }

    #[cfg(feature = "rune-ui")]
    if !cli.headless {
        let outcome = rune_ui::run_native(state, cli.ui_args).await;
        handle.stop().await;
        return outcome;
    }

    wait_for_shutdown(&state).await;
    handle.stop().await;
    Ok(())
}

/// The ready line printed when the harness asks for the server URL.
pub fn ready_line(port: u16) -> serde_json::Value {
    serde_json::json!({
        "event": "ready",
        "url": format!("http://127.0.0.1:{port}"),
        "port": port,
        "pid": std::process::id(),
    })
}

async fn wait_for_shutdown(state: &AppState) {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut terminate = match signal(SignalKind::terminate()) {
            Ok(stream) => stream,
            Err(_) => {
                let _ = tokio::signal::ctrl_c().await;
                state.request_shutdown();
                return;
            }
        };
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = terminate.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
    state.request_shutdown();
}
