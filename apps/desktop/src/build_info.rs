//! Build identity injected by `build.rs`.

pub const SEMVER: &str = env!("CARGO_PKG_VERSION");
pub const COMMIT: &str = env!("GOOFS_BUILD_COMMIT");
pub const BUILD_NUMBER: &str = env!("GOOFS_BUILD_NUMBER");

pub const VERSION: &str = match option_env!("GOOFS_UPDATE_VERSION") {
    Some(version) => version,
    None => concat!(
        env!("CARGO_PKG_VERSION"),
        "+build.",
        env!("GOOFS_BUILD_NUMBER"),
        ".",
        env!("GOOFS_BUILD_COMMIT"),
        env!("GOOFS_BUILD_SUFFIX")
    ),
};
