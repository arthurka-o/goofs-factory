//! Open-source local text to speech: the download catalog, Piper install and synthesis.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use sha2::{Digest, Sha256};

use crate::integrations::support::{clip, http_client, run_blocking};
use crate::integrations::tts::TtsError;
use crate::storage::Storage;

/// Setting that selects the active local model id.
pub const KEY_TTS_LOCAL_MODEL: &str = "integration.tts.local.model";
/// Setting that selects the active TTS mode.
pub const KEY_TTS_MODE: &str = "integration.tts.mode";
/// Largest engine archive the installer accepts.
const MAX_ENGINE_BYTES: u64 = 64 * 1024 * 1024;
/// Largest model artifact the installer accepts.
const MAX_MODEL_BYTES: u64 = 160 * 1024 * 1024;
/// Hosts the local TTS catalog downloads from.
const DOWNLOAD_HOSTS: &[&str] = &["github.com", "huggingface.co"];

/// One in-flight download shown by the TTS catalog progress bar.
#[derive(Debug, Clone, Default)]
pub struct TtsDownload {
    pub model_id: String,
    pub phase: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f32,
}

type DownloadResult = (String, Result<(), String>);

static ACTIVE_DOWNLOADS: LazyLock<Mutex<BTreeMap<String, TtsDownload>>> =
    LazyLock::new(|| Mutex::new(BTreeMap::new()));
static FINISHED_DOWNLOADS: LazyLock<Mutex<Vec<DownloadResult>>> =
    LazyLock::new(|| Mutex::new(Vec::new()));
static INSTALL_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

fn lock_downloads() -> std::sync::MutexGuard<'static, BTreeMap<String, TtsDownload>> {
    ACTIVE_DOWNLOADS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn update_download(model_id: &str, phase: &str, downloaded: u64, total: u64) {
    let mut map = lock_downloads();
    if let Some(entry) = map.get_mut(model_id) {
        entry.phase = phase.to_string();
        entry.downloaded_bytes = downloaded;
        entry.total_bytes = total;
        entry.percent = if total > 0 {
            ((downloaded as f64 / total as f64) * 100.0).clamp(0.0, 100.0) as f32
        } else {
            0.0
        };
    }
}

/// The progress of one active download, when it is running.
pub fn download_progress(model_id: &str) -> Option<TtsDownload> {
    lock_downloads().get(model_id).cloned()
}

/// Whether any model download is still running.
pub fn has_active_downloads() -> bool {
    !lock_downloads().is_empty()
}

/// Whether a finished download awaits pick-up by the window worker.
pub fn has_finished_downloads() -> bool {
    !FINISHED_DOWNLOADS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .is_empty()
}

/// Takes the results of the downloads that finished since the last call.
pub fn take_finished_downloads() -> Vec<DownloadResult> {
    std::mem::take(
        &mut FINISHED_DOWNLOADS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
    )
}

/// One model artifact downloaded into the profile.
#[derive(Debug, Clone, Copy)]
pub struct TtsArtifact {
    pub file: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub bytes: u64,
}

/// How one catalog entry is obtained.
#[derive(Debug, Clone, Copy)]
pub enum TtsInstall {
    /// Downloaded and run by the desktop app through Piper.
    InApp { artifacts: &'static [TtsArtifact] },
    /// Opens the project download page in the browser.
    External,
}

/// One open-source TTS model shown in the catalog.
#[derive(Debug, Clone, Copy)]
pub struct TtsModelSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub engine: &'static str,
    pub license: &'static str,
    pub description: &'static str,
    pub languages: &'static str,
    pub voices: &'static str,
    pub platforms: &'static [&'static str],
    /// Total download size in MB for a first install.
    pub size_mb: u32,
    /// Model-only size in MB when the engine is already installed.
    pub model_mb: u32,
    /// Shared engine size in MB for in-app models.
    pub engine_mb: u32,
    /// Approximate peak memory in MB while speaking.
    pub ram_mb: u32,
    /// Approximate real-time factor; lower is faster than real time.
    pub rtf: f32,
    pub install: TtsInstall,
    pub download_url: &'static str,
    pub source_url: &'static str,
    pub license_url: &'static str,
    pub notes: &'static str,
}

/// One prebuilt Piper engine archive.
struct EngineAsset {
    os: &'static str,
    arch: &'static str,
    archive: &'static str,
    url: &'static str,
    sha256: &'static str,
    bytes: u64,
}

const PIPER_ASSETS: &[EngineAsset] = &[
    EngineAsset {
        os: "linux",
        arch: "x86_64",
        archive: "piper_linux_x86_64.tar.gz",
        url: "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_x86_64.tar.gz",
        sha256: "a50cb45f355b7af1f6d758c1b360717877ba0a398cc8cbe6d2a7a3a26e225992",
        bytes: 26_460_462,
    },
    EngineAsset {
        os: "linux",
        arch: "aarch64",
        archive: "piper_linux_aarch64.tar.gz",
        url: "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_aarch64.tar.gz",
        sha256: "fea0fd2d87c54dbc7078d0f878289f404bd4d6eea6e7444a77835d1537ab88eb",
        bytes: 26_004_717,
    },
    EngineAsset {
        os: "linux",
        arch: "armv7l",
        archive: "piper_linux_armv7l.tar.gz",
        url: "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_armv7l.tar.gz",
        sha256: "c6946fcd57c705ed1d4666ea880f80ba0bbbd14de62ecbdd13460baf3bac8e37",
        bytes: 25_445_955,
    },
    EngineAsset {
        os: "macos",
        arch: "x86_64",
        archive: "piper_macos_x64.tar.gz",
        url: "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_macos_x64.tar.gz",
        sha256: "ced85c0a3df13945b1e623b878a48fdc2854d5c485b4b67f62857cf551deaf8b",
        bytes: 19_146_927,
    },
    EngineAsset {
        os: "macos",
        arch: "aarch64",
        archive: "piper_macos_aarch64.tar.gz",
        url: "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_macos_aarch64.tar.gz",
        sha256: "6b1eb03b3735946cb35216e063e7eebcc33a6bbf5dd96ec0217959bf1cdcb0cc",
        bytes: 19_146_957,
    },
    EngineAsset {
        os: "windows",
        arch: "x86_64",
        archive: "piper_windows_amd64.zip",
        url: "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip",
        sha256: "f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea",
        bytes: 22_477_236,
    },
];

const LESSAC_ARTIFACTS: &[TtsArtifact] = &[
    TtsArtifact {
        file: "en_US-lessac-medium.onnx",
        url: "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx",
        sha256: "5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f",
        bytes: 63_201_294,
    },
    TtsArtifact {
        file: "en_US-lessac-medium.onnx.json",
        url: "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json",
        sha256: "efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0",
        bytes: 4_885,
    },
];

const LJSPEECH_ARTIFACTS: &[TtsArtifact] = &[
    TtsArtifact {
        file: "en_US-ljspeech-high.onnx",
        url: "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/ljspeech/high/en_US-ljspeech-high.onnx",
        sha256: "5d4f08ba6a2a48c44592eed3ce56bf85e9de3dd4e20df90541ae68a8310c029a",
        bytes: 114_199_011,
    },
    TtsArtifact {
        file: "en_US-ljspeech-high.onnx.json",
        url: "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/ljspeech/high/en_US-ljspeech-high.onnx.json",
        sha256: "7e1f4634af596d83cca997fb7a931ba80b70f8a316a2655ee69c55365e0ace14",
        bytes: 4_970,
    },
];

const PIPER_PLATFORMS: &[&str] = &["Linux", "macOS", "Windows"];
const PYTHON_PLATFORMS: &[&str] = &["Linux", "macOS", "Windows"];

/// The curated catalog; sizes and speeds are rounded published or measured values.
pub const TTS_CATALOG: &[TtsModelSpec] = &[
    TtsModelSpec {
        id: "piper-lessac-medium",
        name: "Piper · Lessac (medium)",
        engine: "Piper",
        license: "MIT",
        description: "Warm US English voice and the lightest option. A good default for stream alerts.",
        languages: "English (US)",
        voices: "1 voice per model",
        platforms: PIPER_PLATFORMS,
        size_mb: 89,
        model_mb: 63,
        engine_mb: 26,
        ram_mb: 340,
        rtf: 0.04,
        install: TtsInstall::InApp {
            artifacts: LESSAC_ARTIFACTS,
        },
        download_url: "https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/lessac/medium",
        source_url: "https://github.com/rhasspy/piper",
        license_url: "https://github.com/rhasspy/piper/blob/master/LICENSE.md",
        notes: "Runs offline through the Piper CLI; about 340 MB RAM and roughly 25x real time on a desktop CPU.",
    },
    TtsModelSpec {
        id: "piper-ljspeech-high",
        name: "Piper · LJSpeech (high)",
        engine: "Piper",
        license: "MIT",
        description: "Clear studio-style US English voice with higher fidelity than the medium voice.",
        languages: "English (US)",
        voices: "1 voice per model",
        platforms: PIPER_PLATFORMS,
        size_mb: 140,
        model_mb: 114,
        engine_mb: 26,
        ram_mb: 380,
        rtf: 0.43,
        install: TtsInstall::InApp {
            artifacts: LJSPEECH_ARTIFACTS,
        },
        download_url: "https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/ljspeech/high",
        source_url: "https://github.com/rhasspy/piper",
        license_url: "https://github.com/rhasspy/piper/blob/master/LICENSE.md",
        notes: "Higher quality than Lessac medium but several times slower on one CPU core.",
    },
    TtsModelSpec {
        id: "kitten-tts-nano",
        name: "KittenTTS Nano",
        engine: "KittenTTS",
        license: "Apache-2.0",
        description: "Tiny Apache-licensed model with very low latency; voice quality is light and playful.",
        languages: "English",
        voices: "8 built-in voices",
        platforms: PYTHON_PLATFORMS,
        size_mb: 57,
        model_mb: 57,
        engine_mb: 0,
        ram_mb: 616,
        rtf: 0.06,
        install: TtsInstall::External,
        download_url: "https://huggingface.co/KittenML/kitten-tts-nano-0.8",
        source_url: "https://github.com/KittenML/KittenTTS",
        license_url: "https://www.apache.org/licenses/LICENSE-2.0",
        notes: "ONNX weights; needs an ONNX Runtime integration before Goofs Factory can run it in-app.",
    },
    TtsModelSpec {
        id: "kitten-tts-micro",
        name: "KittenTTS Micro",
        engine: "KittenTTS",
        license: "Apache-2.0",
        description: "Small step up from Nano with a slightly rounder voice and modest resource use.",
        languages: "English",
        voices: "8 built-in voices",
        platforms: PYTHON_PLATFORMS,
        size_mb: 46,
        model_mb: 46,
        engine_mb: 0,
        ram_mb: 681,
        rtf: 0.18,
        install: TtsInstall::External,
        download_url: "https://huggingface.co/KittenML/kitten-tts-micro-0.8",
        source_url: "https://github.com/KittenML/KittenTTS",
        license_url: "https://www.apache.org/licenses/LICENSE-2.0",
        notes: "ONNX weights; open the download page for the model card and voices.",
    },
    TtsModelSpec {
        id: "pocket-tts",
        name: "Pocket TTS",
        engine: "Pocket TTS",
        license: "CC-BY-4.0",
        description: "Streaming voice-prompt model with low first-audio latency and optional voice cloning.",
        languages: "7 languages",
        voices: "Voice prompts and cloning",
        platforms: PYTHON_PLATFORMS,
        size_mb: 236,
        model_mb: 236,
        engine_mb: 0,
        ram_mb: 970,
        rtf: 0.24,
        install: TtsInstall::External,
        download_url: "https://huggingface.co/kyutai/pocket-tts",
        source_url: "https://github.com/kyutai-labs/pocket-tts",
        license_url: "https://creativecommons.org/licenses/by/4.0/",
        notes: "Ships as a Python package and runtime binaries; voice prompts need a short reference clip.",
    },
    TtsModelSpec {
        id: "melo-tts",
        name: "MeloTTS",
        engine: "MeloTTS",
        license: "MIT",
        description: "Multilingual library covering English, Spanish, French, Chinese, Japanese and Korean.",
        languages: "6 languages",
        voices: "1 voice per language",
        platforms: PYTHON_PLATFORMS,
        size_mb: 198,
        model_mb: 198,
        engine_mb: 0,
        ram_mb: 587,
        rtf: 0.17,
        install: TtsInstall::External,
        download_url: "https://github.com/myshell-ai/MeloTTS",
        source_url: "https://github.com/myshell-ai/MeloTTS",
        license_url: "https://github.com/myshell-ai/MeloTTS/blob/main/LICENSE",
        notes: "Installed through Python; good quality per megabyte for multiple languages.",
    },
    TtsModelSpec {
        id: "kokoro-82m",
        name: "Kokoro 82M",
        engine: "Kokoro",
        license: "Apache-2.0",
        description: "High-quality 82M model with 54 voices across eight languages in one download.",
        languages: "8 languages",
        voices: "54 voices",
        platforms: PYTHON_PLATFORMS,
        size_mb: 313,
        model_mb: 313,
        engine_mb: 0,
        ram_mb: 1246,
        rtf: 0.21,
        install: TtsInstall::External,
        download_url: "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX",
        source_url: "https://github.com/hexgrad/kokoro",
        license_url: "https://www.apache.org/licenses/LICENSE-2.0",
        notes: "ONNX Runtime model; needs about 1.2 GB RAM and returns audio after the sentence finishes.",
    },
    TtsModelSpec {
        id: "supertonic-3",
        name: "Supertonic 3",
        engine: "Supertonic",
        license: "OpenRAIL-M",
        description: "Fast on-device multilingual model released under the OpenRAIL-M use terms.",
        languages: "31 languages",
        voices: "5 voices",
        platforms: PYTHON_PLATFORMS,
        size_mb: 380,
        model_mb: 380,
        engine_mb: 0,
        ram_mb: 882,
        rtf: 0.22,
        install: TtsInstall::External,
        download_url: "https://huggingface.co/Supertone/supertonic-3",
        source_url: "https://github.com/Supertone-Inc/supertonic",
        license_url: "https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE",
        notes: "OpenRAIL-M allows commercial use under its use-based restrictions; review the licence first.",
    },
    TtsModelSpec {
        id: "chatterbox-turbo",
        name: "Chatterbox Turbo",
        engine: "Chatterbox",
        license: "MIT",
        description: "Expressive English speech with voice cloning and lightweight paralinguistic control.",
        languages: "English",
        voices: "Voice cloning",
        platforms: PYTHON_PLATFORMS,
        size_mb: 980,
        model_mb: 980,
        engine_mb: 0,
        ram_mb: 1700,
        rtf: 0.93,
        install: TtsInstall::External,
        download_url: "https://huggingface.co/ResembleAI/chatterbox-turbo",
        source_url: "https://github.com/resemble-ai/chatterbox",
        license_url: "https://github.com/resemble-ai/chatterbox/blob/master/LICENSE",
        notes: "Close to real time on CPU and wants around 1.7 GB RAM; best with a GPU.",
    },
    TtsModelSpec {
        id: "qwen3-tts-0.6b",
        name: "Qwen3 TTS 0.6B",
        engine: "Qwen3 TTS",
        license: "Apache-2.0",
        description: "Large multilingual voice-cloning model with natural delivery and custom voices.",
        languages: "Multilingual",
        voices: "Voice cloning and voice design",
        platforms: PYTHON_PLATFORMS,
        size_mb: 1300,
        model_mb: 1300,
        engine_mb: 0,
        ram_mb: 2200,
        rtf: 0.74,
        install: TtsInstall::External,
        download_url: "https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice",
        source_url: "https://github.com/QwenLM/Qwen3-TTS",
        license_url: "https://www.apache.org/licenses/LICENSE-2.0",
        notes: "Largest download in the catalog and needs about 2.2 GB RAM; strongest cloning quality.",
    },
];

/// Looks up one catalog entry by id.
pub fn find(id: &str) -> Option<&'static TtsModelSpec> {
    TTS_CATALOG.iter().find(|spec| spec.id == id)
}

/// The local TTS directory of one profile.
pub fn tts_dir(root: &Path) -> PathBuf {
    root.join("tts")
}

/// The installed Piper engine directory.
pub fn engine_dir(root: &Path) -> PathBuf {
    tts_dir(root).join("piper")
}

/// The Piper executable of one platform.
pub fn engine_binary(root: &Path) -> PathBuf {
    engine_dir(root).join(if cfg!(target_os = "windows") {
        "piper.exe"
    } else {
        "piper"
    })
}

/// Whether the Piper engine is installed in the profile.
pub fn engine_ready(root: &Path) -> bool {
    engine_binary(root).is_file() && engine_dir(root).join("espeak-ng-data").is_dir()
}

/// Directory holding the artifacts of one model.
pub fn model_dir(root: &Path, id: &str) -> PathBuf {
    tts_dir(root).join("models").join(id)
}

/// Whether one catalog entry is installed and runnable in-app.
pub fn is_installed(root: &Path, spec: &TtsModelSpec) -> bool {
    match spec.install {
        TtsInstall::InApp { artifacts } => {
            engine_ready(root)
                && artifacts
                    .iter()
                    .all(|artifact| model_dir(root, spec.id).join(artifact.file).is_file())
        }
        TtsInstall::External => false,
    }
}

/// The installed catalog entries in catalog order.
pub fn installed_models(root: &Path) -> Vec<&'static TtsModelSpec> {
    TTS_CATALOG
        .iter()
        .filter(|spec| is_installed(root, spec))
        .collect()
}

/// The model that speaks when a goof asks for speech.
pub fn resolve_active_model(
    storage: &Storage,
    root: &Path,
    requested: Option<&str>,
) -> Result<&'static TtsModelSpec, TtsError> {
    if let Some(id) = requested
        && let Some(spec) = find(id)
        && is_installed(root, spec)
    {
        return Ok(spec);
    }
    if let Ok(Some(id)) = storage.setting(KEY_TTS_LOCAL_MODEL)
        && !id.trim().is_empty()
        && let Some(spec) = find(id.trim())
        && is_installed(root, spec)
    {
        return Ok(spec);
    }
    installed_models(root).into_iter().next().ok_or_else(|| {
        TtsError::NotConfigured(
            "no local text to speech model is installed; open Settings > TTS to download one"
                .to_string(),
        )
    })
}

fn current_engine_asset() -> Option<&'static EngineAsset> {
    let os = if cfg!(target_os = "linux") {
        "linux"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        ""
    };
    let arch = if cfg!(target_arch = "x86_64") {
        "x86_64"
    } else if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else if cfg!(target_arch = "arm") {
        "armv7l"
    } else {
        ""
    };
    PIPER_ASSETS
        .iter()
        .find(|asset| asset.os == os && asset.arch == arch)
}

fn io_error(error: std::io::Error) -> TtsError {
    TtsError::Vendor(format!("local TTS file error: {error}"))
}

struct DownloadStep {
    model_id: String,
    phase: &'static str,
    base: u64,
    total: u64,
}

fn download_bytes(
    url: &str,
    expected_sha256: &str,
    expected_size: u64,
    max_bytes: u64,
    progress: Option<DownloadStep>,
) -> Result<Vec<u8>, TtsError> {
    let parsed = url::Url::parse(url)
        .map_err(|error| TtsError::NotConfigured(format!("invalid TTS download url: {error}")))?;
    if parsed.scheme() != "https" {
        return Err(TtsError::NotConfigured(
            "TTS downloads must use https".to_string(),
        ));
    }
    let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
    if !DOWNLOAD_HOSTS.contains(&host.as_str()) {
        return Err(TtsError::NotConfigured(format!(
            "TTS download host {host} is not allowed"
        )));
    }
    let http = http_client(Duration::from_secs(600)).map_err(TtsError::Transport)?;
    let url = url.to_string();
    let bytes = run_blocking(async move {
        let response = http
            .get(&url)
            .send()
            .await
            .map_err(|error| TtsError::Transport(error.to_string()))?;
        let status = response.status();
        if !status.is_success() {
            return Err(TtsError::Vendor(format!(
                "the download returned status {}",
                status.as_u16()
            )));
        }
        let mut response = response;
        let mut bytes = Vec::new();
        let mut downloaded = 0u64;
        if let Some(step) = progress.as_ref() {
            update_download(&step.model_id, step.phase, step.base, step.total);
        }
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| TtsError::Transport(error.to_string()))?
        {
            downloaded += chunk.len() as u64;
            if downloaded > max_bytes {
                return Err(TtsError::Vendor(
                    "the download exceeds the size budget".to_string(),
                ));
            }
            bytes.extend_from_slice(&chunk);
            if let Some(step) = progress.as_ref() {
                update_download(
                    &step.model_id,
                    step.phase,
                    step.base + downloaded,
                    step.total,
                );
            }
        }
        Ok(bytes)
    })
    .map_err(TtsError::Transport)?;
    let bytes = bytes?;
    let actual = hex::encode(Sha256::digest(&bytes));
    if !actual.eq_ignore_ascii_case(expected_sha256) {
        return Err(TtsError::Vendor(format!(
            "the download checksum does not match (expected {expected_sha256}, got {actual})"
        )));
    }
    if expected_size > 0 && bytes.len() as u64 != expected_size {
        return Err(TtsError::Vendor(format!(
            "the download size does not match (expected {expected_size} bytes, got {})",
            bytes.len()
        )));
    }
    Ok(bytes)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), TtsError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(io_error)?;
    }
    let temp = path.with_extension(format!(
        "{}.part",
        path.extension()
            .and_then(|value| value.to_str())
            .unwrap_or("download")
    ));
    std::fs::write(&temp, bytes).map_err(io_error)?;
    std::fs::rename(&temp, path).map_err(io_error)?;
    Ok(())
}

fn extract_tar_gz(bytes: &[u8], dest: &Path) -> Result<(), TtsError> {
    let decoder = flate2::read::GzDecoder::new(bytes);
    let mut archive = tar::Archive::new(decoder);
    archive.unpack(dest).map_err(|error| {
        TtsError::Vendor(format!("extracting the Piper engine failed: {error}"))
    })?;
    Ok(())
}

fn extract_zip(bytes: &[u8], dest: &Path) -> Result<(), TtsError> {
    let reader = std::io::Cursor::new(bytes);
    let mut archive = zip::ZipArchive::new(reader).map_err(|error| {
        TtsError::Vendor(format!("opening the Piper engine zip failed: {error}"))
    })?;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|error| {
            TtsError::Vendor(format!("reading the Piper engine zip failed: {error}"))
        })?;
        let raw = entry
            .name()
            .map_err(|error| {
                TtsError::Vendor(format!("reading the Piper engine zip failed: {error}"))
            })?
            .replace('\\', "/");
        let relative = raw.strip_prefix("piper/").unwrap_or(raw.as_str());
        if relative.is_empty() || relative.ends_with('/') {
            continue;
        }
        let relative = Path::new(relative);
        if relative.is_absolute()
            || relative
                .components()
                .any(|part| !matches!(part, std::path::Component::Normal(_)))
        {
            return Err(TtsError::Vendor(
                "the Piper engine archive contains an unsafe path".to_string(),
            ));
        }
        let out = dest.join(relative);
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent).map_err(io_error)?;
        }
        let mut file = std::fs::File::create(&out).map_err(io_error)?;
        let mut buffer = Vec::new();
        entry.read_to_end(&mut buffer).map_err(io_error)?;
        file.write_all(&buffer).map_err(io_error)?;
    }
    Ok(())
}

#[cfg(unix)]
fn mark_executable(dir: &Path) {
    use std::os::unix::fs::PermissionsExt;
    for name in ["piper", "piper_phonemize", "espeak-ng"] {
        let path = dir.join(name);
        if path.is_file()
            && let Ok(metadata) = std::fs::metadata(&path)
        {
            let mut permissions = metadata.permissions();
            permissions.set_mode(permissions.mode() | 0o755);
            let _ = std::fs::set_permissions(&path, permissions);
        }
    }
}

#[cfg(not(unix))]
fn mark_executable(_dir: &Path) {}

fn ensure_engine(root: &Path, model_id: &str, base: u64, total: u64) -> Result<(), TtsError> {
    if engine_ready(root) {
        return Ok(());
    }
    let asset = current_engine_asset().ok_or_else(|| {
        TtsError::NotConfigured(
            "Piper has no prebuilt engine for this platform and CPU".to_string(),
        )
    })?;
    let bytes = download_bytes(
        asset.url,
        asset.sha256,
        asset.bytes,
        MAX_ENGINE_BYTES,
        Some(DownloadStep {
            model_id: model_id.to_string(),
            phase: "Downloading Piper engine",
            base,
            total,
        }),
    )?;
    update_download(
        model_id,
        "Extracting Piper engine",
        base + asset.bytes,
        total,
    );
    let base_dir = tts_dir(root);
    std::fs::create_dir_all(&base_dir).map_err(io_error)?;
    let staging = base_dir.join(format!("engine-staging-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&staging).map_err(io_error)?;
    let extracted = if asset.archive.ends_with(".zip") {
        extract_zip(&bytes, &staging)
    } else {
        extract_tar_gz(&bytes, &staging)
    };
    if let Err(error) = extracted {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(error);
    }
    let source = if staging.join("piper").is_dir() {
        staging.join("piper")
    } else {
        staging.clone()
    };
    let target = engine_dir(root);
    if target.exists() {
        std::fs::remove_dir_all(&target).map_err(io_error)?;
    }
    std::fs::rename(&source, &target).map_err(io_error)?;
    let _ = std::fs::remove_dir_all(&staging);
    mark_executable(&target);
    Ok(())
}

fn install_inner(root: &Path, id: &str) -> Result<&'static TtsModelSpec, TtsError> {
    let spec = find(id)
        .ok_or_else(|| TtsError::NotConfigured(format!("unknown local TTS model: {id}")))?;
    let TtsInstall::InApp { artifacts } = spec.install else {
        return Err(TtsError::NotConfigured(
            "this model is downloaded from its project page".to_string(),
        ));
    };
    let _guard = INSTALL_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let engine_needed = !engine_ready(root);
    let engine_bytes = if engine_needed {
        current_engine_asset()
            .ok_or_else(|| {
                TtsError::NotConfigured(
                    "Piper has no prebuilt engine for this platform and CPU".to_string(),
                )
            })?
            .bytes
    } else {
        0
    };
    let total = engine_bytes + artifacts.iter().map(|artifact| artifact.bytes).sum::<u64>();
    let mut completed = 0u64;
    update_download(id, "Preparing download", 0, total);
    if engine_needed {
        ensure_engine(root, id, completed, total)?;
        completed += engine_bytes;
    }
    let dir = model_dir(root, id);
    std::fs::create_dir_all(&dir).map_err(io_error)?;
    for artifact in artifacts {
        let path = dir.join(artifact.file);
        if path.is_file() {
            completed += artifact.bytes;
            update_download(id, "Checking existing files", completed, total);
            continue;
        }
        let bytes = download_bytes(
            artifact.url,
            artifact.sha256,
            artifact.bytes,
            MAX_MODEL_BYTES,
            Some(DownloadStep {
                model_id: id.to_string(),
                phase: "Downloading voice model",
                base: completed,
                total,
            }),
        )?;
        update_download(
            id,
            "Installing voice model",
            completed + artifact.bytes,
            total,
        );
        write_atomic(&path, &bytes)?;
        completed += artifact.bytes;
        update_download(id, "Downloaded", completed, total);
    }
    Ok(spec)
}

/// Downloads and installs one in-app catalog model into the profile.
pub fn install(root: &Path, id: &str) -> Result<&'static TtsModelSpec, TtsError> {
    install_inner(root, id)
}

/// Starts one catalog download on its own thread, reporting progress to the window.
pub fn start_install(root: PathBuf, id: &str) -> Result<&'static TtsModelSpec, TtsError> {
    let spec = find(id)
        .ok_or_else(|| TtsError::NotConfigured(format!("unknown local TTS model: {id}")))?;
    let TtsInstall::InApp { .. } = spec.install else {
        return Err(TtsError::NotConfigured(
            "this model is downloaded from its project page".to_string(),
        ));
    };
    {
        let mut map = lock_downloads();
        if map.contains_key(id) {
            return Ok(spec);
        }
        map.insert(
            id.to_string(),
            TtsDownload {
                model_id: id.to_string(),
                phase: "Waiting to download".to_string(),
                ..TtsDownload::default()
            },
        );
    }
    let model_id = id.to_string();
    let spawned = std::thread::Builder::new()
        .name("goofs-tts-install".to_string())
        .spawn(move || {
            let result = install_inner(&root, &model_id).map(|_| ());
            lock_downloads().remove(&model_id);
            FINISHED_DOWNLOADS
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push((model_id, result.map_err(|error| error.to_string())));
        });
    if let Err(error) = spawned {
        lock_downloads().remove(id);
        return Err(TtsError::Transport(format!(
            "starting the TTS download failed: {error}"
        )));
    }
    Ok(spec)
}

/// Synthesizes one phrase with an installed Piper voice and returns WAV bytes.
pub fn synthesize(root: &Path, id: &str, text: &str) -> Result<Vec<u8>, TtsError> {
    if text.trim().is_empty() {
        return Err(TtsError::Vendor("the phrase is empty".to_string()));
    }
    let spec = find(id)
        .ok_or_else(|| TtsError::NotConfigured(format!("unknown local TTS model: {id}")))?;
    let TtsInstall::InApp { artifacts } = spec.install else {
        return Err(TtsError::NotConfigured(format!(
            "{} is not runnable locally",
            spec.name
        )));
    };
    if !engine_ready(root) {
        return Err(TtsError::NotConfigured(
            "the Piper engine is not installed".to_string(),
        ));
    }
    let dir = model_dir(root, id);
    for artifact in artifacts {
        if !dir.join(artifact.file).is_file() {
            return Err(TtsError::NotConfigured(format!(
                "the local TTS model {} is not installed",
                spec.name
            )));
        }
    }
    let model_file = artifacts
        .iter()
        .find(|artifact| artifact.file.ends_with(".onnx"))
        .ok_or_else(|| TtsError::Vendor("the model has no onnx file".to_string()))?;
    let config_file = artifacts
        .iter()
        .find(|artifact| artifact.file.ends_with(".onnx.json"))
        .ok_or_else(|| TtsError::Vendor("the model has no config file".to_string()))?;
    let scratch = root.join("scratch");
    std::fs::create_dir_all(&scratch).map_err(io_error)?;
    let output_path = scratch.join(format!("tts-{}.wav", uuid::Uuid::new_v4()));
    let binary = engine_binary(root);
    let directory = engine_dir(root);
    let mut command = Command::new(&binary);
    command
        .arg("-m")
        .arg(dir.join(model_file.file))
        .arg("-c")
        .arg(dir.join(config_file.file))
        .arg("-f")
        .arg(&output_path)
        .arg("-q")
        .current_dir(&directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        let mut paths = vec![directory.clone()];
        if let Some(existing) = std::env::var_os("LD_LIBRARY_PATH") {
            paths.extend(std::env::split_paths(&existing));
        }
        if let Ok(joined) = std::env::join_paths(paths) {
            command.env("LD_LIBRARY_PATH", joined);
        }
    }
    let mut child = command.spawn().map_err(|error| {
        TtsError::Vendor(format!("starting the local TTS engine failed: {error}"))
    })?;
    if let Some(mut stdin) = child.stdin.take()
        && let Err(error) = stdin.write_all(text.as_bytes())
    {
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_file(&output_path);
        return Err(TtsError::Vendor(format!(
            "sending text to the local TTS engine failed: {error}"
        )));
    }
    let output = child.wait_with_output().map_err(|error| {
        TtsError::Vendor(format!("waiting for the local TTS engine failed: {error}"))
    })?;
    let result = if output.status.success() {
        match std::fs::read(&output_path) {
            Ok(bytes) if bytes.starts_with(b"RIFF") => Ok(bytes),
            Ok(_) => Err(TtsError::Vendor(
                "the local TTS engine returned no WAV audio".to_string(),
            )),
            Err(error) => Err(TtsError::Vendor(format!(
                "reading the local TTS audio failed: {error}"
            ))),
        }
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        Err(TtsError::Vendor(format!(
            "the local TTS engine failed: {}",
            clip(stderr.trim(), 200)
        )))
    };
    let _ = std::fs::remove_file(&output_path);
    result
}
