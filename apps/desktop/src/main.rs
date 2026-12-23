//! The `goofs-factory` binary.

#![cfg_attr(beta_windows, windows_subsystem = "windows")]

use std::process::ExitCode;

use goofs_desktop::Cli;

fn main() -> ExitCode {
    #[cfg(feature = "rune-ui")]
    if goofs_desktop::updater::run_helper() {
        return ExitCode::SUCCESS;
    }
    let cli = match Cli::parse(std::env::args().skip(1)) {
        Ok(cli) => cli,
        Err(error) => {
            eprintln!("goofs-factory: {error}");
            return ExitCode::from(2);
        }
    };
    if cli.version {
        let version = goofs_desktop::build_info::VERSION;
        if let Some(channel) = option_env!("GOOFS_UPDATE_CHANNEL") {
            println!("goofs-factory {version} ({channel})");
        } else {
            println!("goofs-factory {version}");
        }
        return ExitCode::SUCCESS;
    }
    if cli.help {
        print!("{}", Cli::usage());
        return ExitCode::SUCCESS;
    }
    init_tracing();
    #[cfg(feature = "rune-ui")]
    goofs_desktop::telemetry::install_panic_hook();
    #[cfg(not(feature = "rune-ui"))]
    goofs_desktop::opencode_session::install_panic_hook();
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("goofs-factory: cannot start the runtime: {error}");
            return ExitCode::from(1);
        }
    };
    let reopen = cli.reopen;
    match runtime.block_on(goofs_desktop::run(cli)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) if reopen => {
            eprintln!("goofs-factory: {error:#}");
            ExitCode::FAILURE
        }
        Err(error) => {
            eprintln!("goofs-factory: {error:#}");
            goofs_desktop::opencode_session::report(
                file!(),
                line!(),
                "Goofs Factory exited with an error",
                &format!("{error:#}"),
                "",
            );
            ExitCode::from(1)
        }
    }
}

/// Logs go to stderr so the test channel on stdout stays machine readable.
fn init_tracing() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stderr)
        .try_init();
}
