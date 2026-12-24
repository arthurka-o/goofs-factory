//! Flags and environment with safe defaults: loopback bind, empty model allowlists, Stripe live mode off.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;

use thiserror::Error;
use url::Url;

pub(crate) const MAX_UPSTREAM_TIMEOUT_MS: i64 = 600_000;
pub const GO_MODEL: &str = "deepseek-v4.1-flash";
const GO_BASE: &str = "https://opencode.ai/inference/go/openai/v1";
const DEFAULT_BIND: &str = "127.0.0.1:8787";
const DEFAULT_DATABASE_URL: &str = "postgres://postgres@127.0.0.1:5432/goofs_factory";
/// Stripe's real API. A different base URL means a test or fake Stripe.
pub const STRIPE_API_BASE_URL: &str = "https://api.stripe.com";
const MAX_PRICE_MICROCENTS: i64 = 1_000_000_000;
const TEST_LLM_MODELS: &[&str] = &[
    "default",
    "DeepSeek-Flash",
    "fake-llm",
    "fake-llm-fail",
    "fake-llm-slow",
    "fake-llm-timeout",
    "fake-llm-no-usage",
    "fake-llm-empty",
    "fake-llm-overuse",
];
const TEST_TTS_MODELS: &[&str] = &[
    "tts",
    "fake-tts",
    "fake-tts-fail",
    "fake-tts-slow",
    "fake-tts-timeout",
    "fake-tts-no-usage",
    "fake-tts-overuse",
];
/// The webhook secret test mode uses when none is configured.
pub const TEST_WEBHOOK_SECRET: &str = "whsec_test_goofs_factory";
/// The Stripe price id test mode uses when none is configured.
pub const TEST_PRICE_PRO: &str = "price_test_goofs_pro";

/// Why a configuration value was refused. Messages never repeat the value, which may be a secret.
#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("unknown flag {0}")]
    UnknownFlag(String),
    #[error("flag {0} expects a value")]
    MissingValue(String),
    #[error("{name} must be {reason}")]
    Invalid { name: &'static str, reason: String },
}

/// One metered vendor: base URL, key, model allowlist and list price.
#[derive(Clone)]
pub struct VendorConfig {
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub models: Vec<String>,
    pub price_micro_cents_per_unit: i64,
}

/// Stripe REST and webhook settings. Live mode stays off until it is allowed explicitly.
#[derive(Clone)]
pub struct StripeConfig {
    pub secret_key: Option<String>,
    pub webhook_secret: Option<String>,
    pub base_url: String,
    pub price_pro: Option<String>,
    pub allow_live: bool,
    pub tolerance_seconds: i64,
}

/// Everything the server needs to boot.
#[derive(Clone)]
pub struct Config {
    pub database_url: String,
    pub create_database: bool,
    pub db_pool_size: usize,
    pub db_connect_attempts: u32,
    pub db_connect_retry: Duration,
    pub bind_addr: SocketAddr,
    pub app_public_url: Option<String>,
    pub kill_switch: bool,
    pub beta_twitch_client_id: Option<String>,
    pub test_twitch_port: Option<u16>,
    pub test_mode: bool,
    pub test_control_key: Option<String>,
    pub test_account_email: String,
    pub admin_token: Option<String>,
    pub signing_key_path: Option<PathBuf>,
    pub library_dir: Option<PathBuf>,
    pub library_release_id: Option<String>,
    pub beta_inference_enabled: bool,
    pub beta_billing_day: i64,
    pub beta_billing_second_utc: i64,
    pub opencode_go: bool,
    pub llm: VendorConfig,
    pub tts: VendorConfig,
    pub fake_upstream: bool,
    pub fake_delay: Duration,
    pub llm_max_output_tokens: i64,
    pub llm_model: Option<String>,
    pub llm_reasoning_effort: Option<String>,
    pub gateway_max_request_bytes: usize,
    pub upstream_timeout: Duration,
    pub spend_limit_micro_cents: i64,
    pub concurrency_limit: i64,
    pub request_limit_per_minute: i64,
    pub reservation_ttl_ms: i64,
    pub session_ttl_ms: i64,
    pub refresh_ttl_ms: i64,
    pub auth_code_ttl_ms: i64,
    pub stripe: StripeConfig,
    pub print_ready: bool,
    pub help: bool,
    pub version: bool,
}

impl Config {
    /// Reads flags first and the environment second; a flag wins over its variable.
    pub fn from_args<I, F>(args: I, env: F) -> Result<Self, ConfigError>
    where
        I: IntoIterator<Item = String>,
        F: Fn(&str) -> Option<String>,
    {
        let mut flags: Vec<(String, Option<String>)> = Vec::new();
        let mut args = args.into_iter();
        while let Some(arg) = args.next() {
            let value = match arg.as_str() {
                "--help" | "-h" | "--version" | "-V" | "--test-mode" | "--kill-switch"
                | "--create-database" | "--print-ready" => None,
                "--database-url" | "--bind" | "--public-url" | "--signing-key"
                | "--library-dir" => Some(
                    args.next()
                        .ok_or_else(|| ConfigError::MissingValue(arg.clone()))?,
                ),
                other => return Err(ConfigError::UnknownFlag(other.to_string())),
            };
            flags.push((arg, value));
        }
        let flag = |name: &str| {
            flags
                .iter()
                .find(|(key, _)| key == name)
                .and_then(|(_, value)| value.clone())
        };
        let has = |name: &str| flags.iter().any(|(key, _)| key == name);
        let text = |name: &str, flag_name: &str| flag(flag_name).or_else(|| env(name));
        let optional = |name: &str, flag_name: &str| {
            text(name, flag_name)
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
        };
        let boolean =
            |name: &'static str, flag_name: &str, default: bool| -> Result<bool, ConfigError> {
                if has(flag_name) {
                    return Ok(true);
                }
                match env(name) {
                    Some(value) => parse_bool(&value).ok_or_else(|| ConfigError::Invalid {
                        name,
                        reason: "a boolean".to_string(),
                    }),
                    None => Ok(default),
                }
            };
        let integer =
            |name: &'static str, min: i64, max: i64, default: i64| -> Result<i64, ConfigError> {
                match env(name) {
                    Some(value) => parse_i64(name, &value, min, max),
                    None => Ok(default),
                }
            };
        let seconds =
            |name: &'static str, min: i64, max: i64, default: i64| -> Result<i64, ConfigError> {
                Ok(integer(name, min, max, default)? * 1000)
            };

        let test_mode = boolean("TEST_MODE", "--test-mode", false)?;
        let bind_addr = text("BIND_ADDR", "--bind")
            .unwrap_or_else(|| DEFAULT_BIND.to_string())
            .parse::<SocketAddr>()
            .map_err(|_| ConfigError::Invalid {
                name: "BIND_ADDR",
                reason: "a host:port address".to_string(),
            })?;
        if test_mode && !bind_addr.ip().is_loopback() {
            return Err(ConfigError::Invalid {
                name: "BIND_ADDR",
                reason: "a loopback address while test mode is on".to_string(),
            });
        }
        let database_url = text("DATABASE_URL", "--database-url")
            .unwrap_or_else(|| DEFAULT_DATABASE_URL.to_string());
        let parsed_database = Url::parse(&database_url).map_err(|_| ConfigError::Invalid {
            name: "DATABASE_URL",
            reason: "a postgres:// URL".to_string(),
        })?;
        if !matches!(parsed_database.scheme(), "postgres" | "postgresql") {
            return Err(ConfigError::Invalid {
                name: "DATABASE_URL",
                reason: "a postgres:// URL".to_string(),
            });
        }
        let app_public_url = optional("APP_PUBLIC_URL", "--public-url")
            .map(|value| normalize_url("APP_PUBLIC_URL", &value))
            .transpose()?;
        let stripe_base_url = match optional("STRIPE_BASE_URL", "") {
            Some(value) => normalize_url("STRIPE_BASE_URL", &value)?,
            None => STRIPE_API_BASE_URL.to_string(),
        };
        let fake_upstream = match env("GATEWAY_FAKE_UPSTREAM") {
            Some(value) => parse_bool(&value).ok_or_else(|| ConfigError::Invalid {
                name: "GATEWAY_FAKE_UPSTREAM",
                reason: "a boolean".to_string(),
            })?,
            None => test_mode,
        };
        let opencode_go = match optional("LLM_PROVIDER", "").as_deref() {
            None | Some("default") => false,
            Some("opencode-go") => true,
            _ => {
                return Err(ConfigError::Invalid {
                    name: "LLM_PROVIDER",
                    reason: "default or opencode-go".into(),
                });
            }
        };
        // Go has a dedicated credential and a pinned origin. Keep the default provider available for rollback.
        let (base_url, api_key, models, llm_model) = if opencode_go {
            let (base, key) = if test_mode && fake_upstream {
                (None, None)
            } else {
                let invalid = || ConfigError::Invalid {
                    name: "OPENCODE_GO_KEY_FILE",
                    reason: "a readable file with one API key".into(),
                };
                let path = optional("OPENCODE_GO_KEY_FILE", "").ok_or_else(invalid)?;
                let secret = std::fs::read_to_string(path).map_err(|_| invalid())?;
                let key = secret.trim();
                if key.is_empty() || !key.bytes().all(|b| b.is_ascii_graphic()) {
                    return Err(invalid());
                }
                (Some(GO_BASE.to_string()), Some(key.to_string()))
            };
            (
                base,
                key,
                vec![GO_MODEL.to_string()],
                Some(GO_MODEL.to_string()),
            )
        } else {
            (
                optional("LLM_BASE_URL", "")
                    .map(|value| normalize_url("LLM_BASE_URL", &value))
                    .transpose()?,
                optional("LLM_API_KEY", ""),
                model_list(env("GATEWAY_LLM_MODELS"), test_mode, TEST_LLM_MODELS)?,
                optional("LLM_MODEL", ""),
            )
        };
        let spend_limit_cents = integer("SPEND_LIMIT_CENTS", 0, 100_000_000, 1000)?;

        Ok(Self {
            database_url,
            create_database: boolean("DATABASE_CREATE_IF_MISSING", "--create-database", false)?,
            db_pool_size: integer("DB_POOL_SIZE", 1, 64, 4)? as usize,
            db_connect_attempts: integer("DB_CONNECT_ATTEMPTS", 1, 1000, 30)? as u32,
            db_connect_retry: Duration::from_millis(
                integer("DB_CONNECT_RETRY_MS", 10, 60_000, 500)? as u64,
            ),
            bind_addr,
            app_public_url,
            kill_switch: boolean("KILL_SWITCH", "--kill-switch", false)?,
            test_mode,
            beta_twitch_client_id: optional("BETA_TWITCH_CLIENT_ID", ""),
            test_twitch_port: if test_mode {
                optional("TEST_TWITCH_PORT", "")
                    .map(|value| parse_i64("TEST_TWITCH_PORT", &value, 1, 65535))
                    .transpose()?
                    .map(|port| port as u16)
            } else {
                None
            },
            test_control_key: optional("TEST_CONTROL_KEY", ""),
            test_account_email: optional("TEST_ACCOUNT_EMAIL", "")
                .unwrap_or_else(|| "test@goofs.local".to_string()),
            admin_token: optional("ADMIN_TOKEN", ""),
            signing_key_path: optional("SIGNING_KEY_PATH", "--signing-key").map(PathBuf::from),
            library_dir: optional("LIBRARY_DIR", "--library-dir").map(PathBuf::from),
            library_release_id: optional("LIBRARY_RELEASE_ID", ""),
            beta_inference_enabled: env("BETA_INFERENCE_ENABLED").as_deref() == Some("true")
                && opencode_go,
            beta_billing_day: integer("BETA_BILLING_DAY", 1, 31, 30)?,
            beta_billing_second_utc: integer("BETA_BILLING_SECOND_UTC", 0, 86399, 43910)?,
            opencode_go,
            llm: VendorConfig {
                base_url,
                api_key,
                models,
                price_micro_cents_per_unit: integer(
                    "LLM_PRICE_MICROCENTS_PER_UNIT",
                    0,
                    MAX_PRICE_MICROCENTS,
                    100,
                )?,
            },
            tts: VendorConfig {
                base_url: optional("TTS_BASE_URL", "")
                    .map(|value| normalize_url("TTS_BASE_URL", &value))
                    .transpose()?,
                api_key: optional("TTS_API_KEY", ""),
                models: model_list(env("GATEWAY_TTS_MODELS"), test_mode, TEST_TTS_MODELS)?,
                price_micro_cents_per_unit: integer(
                    "TTS_PRICE_MICROCENTS_PER_UNIT",
                    0,
                    MAX_PRICE_MICROCENTS,
                    30_000,
                )?,
            },
            fake_upstream,
            fake_delay: Duration::from_millis(
                integer("GATEWAY_FAKE_DELAY_MS", 0, 600_000, 1500)? as u64
            ),
            llm_max_output_tokens: integer("LLM_MAX_OUTPUT_TOKENS", 1, 1_000_000, 4096)?,
            llm_model,
            llm_reasoning_effort: optional("LLM_REASONING_EFFORT", "")
                .map(|value| {
                    let lower = value.to_ascii_lowercase();
                    if lower == "default" {
                        return Ok(None);
                    }
                    if matches!(
                        lower.as_str(),
                        "none" | "low" | "medium" | "high" | "xhigh" | "max"
                    ) {
                        Ok(Some(lower))
                    } else {
                        Err(ConfigError::Invalid {
                            name: "LLM_REASONING_EFFORT",
                            reason: "one of default, none, low, medium, high, xhigh or max"
                                .to_string(),
                        })
                    }
                })
                .transpose()?
                .flatten(),
            gateway_max_request_bytes: integer(
                "GATEWAY_MAX_REQUEST_BYTES",
                1024,
                4_194_304,
                262_144,
            )? as usize,
            upstream_timeout: Duration::from_millis(integer(
                "GATEWAY_UPSTREAM_TIMEOUT_MS",
                100,
                MAX_UPSTREAM_TIMEOUT_MS,
                60_000,
            )? as u64),
            spend_limit_micro_cents: spend_limit_cents * 1_000_000,
            concurrency_limit: integer("CONCURRENCY_LIMIT", 1, 10_000, 4)?,
            request_limit_per_minute: integer("REQUEST_LIMIT_PER_MINUTE", 1, 1_000_000, 60)?,
            reservation_ttl_ms: seconds("RESERVATION_TTL_SECONDS", 30, 3600, 600)?,
            session_ttl_ms: seconds("SESSION_TTL_SECONDS", 60, 86_400, 3600)?,
            refresh_ttl_ms: seconds("REFRESH_TTL_SECONDS", 60, 31_536_000, 2_592_000)?,
            auth_code_ttl_ms: seconds("AUTH_CODE_TTL_SECONDS", 10, 600, 300)?,
            stripe: StripeConfig {
                secret_key: optional("STRIPE_SECRET_KEY", ""),
                webhook_secret: optional("STRIPE_WEBHOOK_SECRET", "")
                    .or_else(|| test_mode.then(|| TEST_WEBHOOK_SECRET.to_string())),
                base_url: stripe_base_url,
                price_pro: optional("STRIPE_PRICE_PRO", "")
                    .or_else(|| test_mode.then(|| TEST_PRICE_PRO.to_string())),
                allow_live: boolean("STRIPE_ALLOW_LIVE", "", false)?,
                tolerance_seconds: integer("STRIPE_WEBHOOK_TOLERANCE_SECONDS", 1, 86_400, 300)?,
            },
            print_ready: has("--print-ready"),
            help: has("--help") || has("-h"),
            version: has("--version") || has("-V"),
        })
    }

    /// The command line and environment reference.
    pub fn usage() -> &'static str {
        "goofs-server [--bind ADDR] [--database-url URL] [--public-url URL] [--kill-switch]\n\
         \x20            [--test-mode] [--create-database] [--signing-key PATH] [--library-dir DIR]\n\
         \x20            [--print-ready] [--version] [--help]\n\n\
         Flags override the environment. LLM_PROVIDER=opencode-go reads OPENCODE_GO_KEY_FILE; default uses LLM_BASE_URL.\n"
    }
}

fn parse_bool(value: &str) -> Option<bool> {
    match value.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Some(true),
        "0" | "false" | "no" | "off" => Some(false),
        _ => None,
    }
}

fn parse_i64(name: &'static str, value: &str, min: i64, max: i64) -> Result<i64, ConfigError> {
    value
        .trim()
        .parse::<i64>()
        .ok()
        .filter(|parsed| (min..=max).contains(parsed))
        .ok_or_else(|| ConfigError::Invalid {
            name,
            reason: format!("an integer between {min} and {max}"),
        })
}

fn normalize_url(name: &'static str, value: &str) -> Result<String, ConfigError> {
    let invalid = || ConfigError::Invalid {
        name,
        reason: "an absolute http(s) URL without query or fragment".to_string(),
    };
    let mut url = Url::parse(value).map_err(|_| invalid())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(invalid());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(invalid());
    }
    url.set_query(None);
    url.set_fragment(None);
    Ok(url.to_string().trim_end_matches('/').to_string())
}

fn model_list(
    value: Option<String>,
    test_mode: bool,
    test_models: &[&str],
) -> Result<Vec<String>, ConfigError> {
    let Some(value) = value else {
        return Ok(if test_mode {
            test_models.iter().map(|model| model.to_string()).collect()
        } else {
            Vec::new()
        });
    };
    let mut models: Vec<String> = Vec::new();
    for model in value
        .split(',')
        .map(str::trim)
        .filter(|model| !model.is_empty())
    {
        if model.chars().count() > 128 {
            return Err(ConfigError::Invalid {
                name: "GATEWAY_LLM_MODELS or GATEWAY_TTS_MODELS",
                reason: "model names of at most 128 characters".to_string(),
            });
        }
        if !models.iter().any(|known| known == model) {
            models.push(model.to_string());
        }
    }
    Ok(models)
}
