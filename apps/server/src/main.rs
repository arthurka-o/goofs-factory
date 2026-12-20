//! The `goofs-server` binary: configuration, tracing, runtime and graceful shutdown.

use std::path::PathBuf;
use std::process::ExitCode;

use goofs_server::Server;
use goofs_server::config::Config;

fn main() -> ExitCode {
    let config = match Config::from_args(std::env::args().skip(1), |name| std::env::var(name).ok())
    {
        Ok(config) => config,
        Err(error) => {
            eprintln!("goofs-server: {error}");
            eprint!("{}", Config::usage());
            return ExitCode::from(2);
        }
    };
    if config.help {
        print!("{}", Config::usage());
        return ExitCode::SUCCESS;
    }
    if config.version {
        println!("goofs-server {}", env!("CARGO_PKG_VERSION"));
        return ExitCode::SUCCESS;
    }
    init_diagnostics(&config);
    init_tracing();
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("goofs-server: cannot start the runtime: {error}");
            return ExitCode::from(1);
        }
    };
    let outcome = runtime.block_on(async {
        let server = Server::start(config).await?;
        if server.state().config.print_ready {
            println!("{}", server.ready_line());
        }
        let origin = server.state().origin.clone();
        tracing::info!(origin = %origin, "server ready");
        server.run(shutdown_signal()).await
    });
    match outcome {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!(error = %format!("{error:#}"), "server stopped");
            ExitCode::from(1)
        }
    }
}

fn init_diagnostics(config: &Config) {
    let explicit = std::env::var_os("GOOFS_SERVER_DIAGNOSTICS_DIR")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty());
    let dir = match explicit {
        Some(dir) => Some(dir),
        None if config.test_mode => None,
        None => std::env::var_os("XDG_STATE_HOME")
            .map(PathBuf::from)
            .filter(|path| !path.as_os_str().is_empty())
            .map(|state| state.join("goofs-factory-server").join("diagnostics"))
            .or_else(|| {
                std::env::var_os("HOME")
                    .map(PathBuf::from)
                    .filter(|path| !path.as_os_str().is_empty())
                    .map(|home| {
                        home.join(".local")
                            .join("state")
                            .join("goofs-factory-server")
                            .join("diagnostics")
                    })
            }),
    };
    if let Some(dir) = dir {
        goofs_server::diagnostics::init(&dir);
    }
}

/// Resolves on SIGINT or SIGTERM.
async fn shutdown_signal() {
    let interrupt = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(error) => {
                tracing::warn!(error = %error, "cannot listen for SIGTERM");
                std::future::pending::<()>().await;
            }
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = interrupt => {}
        _ = terminate => {}
    }
    tracing::info!("shutdown signal received");
}

/// Logs go to stderr so the ready line on stdout stays machine readable.
fn init_tracing() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    let json = std::env::var("LOG_FORMAT").is_ok_and(|format| format == "json");
    let builder = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stderr);
    let _ = if json {
        builder.json().try_init()
    } else {
        builder.try_init()
    };
}
