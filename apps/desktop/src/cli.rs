//! The command line of the desktop app.

use std::path::PathBuf;

use thiserror::Error;

/// Failures of the command line.
#[derive(Debug, Error)]
pub enum CliError {
    #[error("unknown flag: {0}")]
    UnknownFlag(String),
    #[error("flag {0} needs a value")]
    MissingValue(&'static str),
    #[error("invalid port: {0}")]
    InvalidPort(String),
    #[error("port 0 is only allowed in test mode")]
    EphemeralPortOutsideTestMode,
    #[error("--test-mode and --test-rpc need the test-tooling feature")]
    TestToolingMissing,
}

/// The parsed command line.
#[derive(Debug, Clone, Default)]
pub struct Cli {
    pub profile: Option<PathBuf>,
    pub port: Option<u16>,
    pub headless: bool,
    pub reopen: bool,
    pub live: bool,
    pub test_mode: bool,
    pub test_rpc: bool,
    pub print_url: bool,
    pub check_overlay: bool,
    pub version: bool,
    pub help: bool,
    /// Rune tooling arguments passed after `--` (for example `--snap`, `--tree`, `--script`).
    pub ui_args: Vec<String>,
}

impl Cli {
    /// Parses the arguments of the binary.
    pub fn parse(args: impl IntoIterator<Item = String>) -> Result<Self, CliError> {
        let mut cli = Cli::default();
        let mut args = args.into_iter();
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--" => {
                    cli.ui_args = args.collect();
                    break;
                }
                "--headless" => cli.headless = true,
                "--reopen" => cli.reopen = true,
                "--live" => cli.live = true,
                "--test-mode" => cli.test_mode = true,
                "--test-rpc" => cli.test_rpc = true,
                "--print-url" => cli.print_url = true,
                "--check-overlay" => cli.check_overlay = true,
                "--version" | "-V" => cli.version = true,
                "--help" | "-h" => cli.help = true,
                "--profile" => {
                    let value = args.next().ok_or(CliError::MissingValue("--profile"))?;
                    cli.profile = Some(PathBuf::from(value));
                }
                "--port" => {
                    let value = args.next().ok_or(CliError::MissingValue("--port"))?;
                    cli.port = Some(parse_port(&value)?);
                }
                other => {
                    if let Some(value) = other.strip_prefix("--profile=") {
                        cli.profile = Some(PathBuf::from(value));
                    } else if let Some(value) = other.strip_prefix("--port=") {
                        cli.port = Some(parse_port(value)?);
                    } else {
                        return Err(CliError::UnknownFlag(other.to_string()));
                    }
                }
            }
        }
        cli.validate()?;
        Ok(cli)
    }

    fn validate(&self) -> Result<(), CliError> {
        #[cfg(not(feature = "test-tooling"))]
        if self.test_mode || self.test_rpc {
            return Err(CliError::TestToolingMissing);
        }
        if self.port == Some(0) && !self.test_mode {
            return Err(CliError::EphemeralPortOutsideTestMode);
        }
        Ok(())
    }

    /// The usage text of the binary.
    pub fn usage() -> &'static str {
        "goofs-factory [--profile DIR] [--port N] [--headless] [--reopen] [--live] [--test-mode] \
         [--test-rpc] [--print-url] [--check-overlay] [--version]\n\n         --profile DIR  use a profile directory\n         --port N      bind the loopback port (0 picks one, test mode only)\n         --headless    run without the native window\n         --reopen      show an existing window or exit unsuccessfully\n         --live        call the live vendors; test mode uses the fakes\n         --test-mode   use the profile file store and fake vendors\n         --test-rpc    speak the test JSON-RPC on stdin and stdout\n         --print-url   print the ready line with the server URL\n         --check-overlay  check the built-in overlay renderer and exit\n         --version     print the version\n"
    }
}

fn parse_port(value: &str) -> Result<u16, CliError> {
    value
        .parse::<u16>()
        .map_err(|_| CliError::InvalidPort(value.to_string()))
}
