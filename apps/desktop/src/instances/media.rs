//! Streamer media is copied into the profile, separate from the signed package and shared asset catalog.
use super::*;
#[path = "media_manage.rs"]
pub mod manage;
use crate::goofs::fsutil::{read_bounded, resolve_confined, write_atomic};
use std::path::{Path, PathBuf};

const INDEX: &str = "studio.media.v1";
const MAX_ITEMS: usize = 64;
const MAX_TOTAL: u64 = 128 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Item {
    pub name: String,
    pub asset: BootAsset,
}

fn error(message: &str) -> GoofError {
    GoofError::new("studio_media", message)
}

pub fn library(core: &AppCore) -> GoofResult<Vec<Item>> {
    let Some(raw) = core.storage().setting(INDEX)? else {
        return Ok(vec![]);
    };
    let items: Vec<Item> =
        serde_json::from_str(&raw).map_err(|_| error("Could not read the media library."))?;
    if items.len() > MAX_ITEMS
        || items.iter().any(|i| {
            !is_sha256_digest(&i.asset.hash)
                || i.asset.bytes > MAX_GOOF_ASSET_BYTES
                || !matches!(i.asset.mime.as_str(), "audio/wav" | "image/png")
        })
    {
        return Err(error("Invalid media library entry."));
    }
    Ok(items)
}

fn path(core: &AppCore, hash: &str) -> GoofResult<PathBuf> {
    if !is_sha256_digest(hash) {
        return Err(error("Invalid media ID."));
    }
    resolve_confined(&core.paths().root, &format!("studio-media/{hash}"))
}

pub(crate) fn read(core: &AppCore, asset: &BootAsset) -> GoofResult<Vec<u8>> {
    let bytes = read_bounded(&path(core, &asset.hash)?, MAX_GOOF_ASSET_BYTES)
        .map_err(|_| error("Media is missing. Import the file again in Ready."))?;
    let signature = match asset.mime.as_str() {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "audio/wav" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE"),
        _ => false,
    };
    if !signature || bytes.len() as u64 != asset.bytes || fingerprint_bytes(&bytes) != asset.hash {
        return Err(error(
            "Media changed. Import the original file again in Ready.",
        ));
    }
    Ok(bytes)
}

pub(super) fn import(core: &AppCore, source: &Path, group: &str) -> GoofResult<Item> {
    if !source.is_absolute() || !source.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return Err(error("Choose a regular file on this computer."));
    }
    let raw = read_bounded(source, MAX_GOOF_ASSET_BYTES)
        .map_err(|_| error("Choose a readable file up to 8 MiB."))?;
    let (mime, bytes) = match group {
        "audio" => (
            "audio/wav",
            wav(&raw).ok_or_else(|| error("Choose a 16-bit PCM WAV file, mono or stereo."))?,
        ),
        "image" => (
            "image/png",
            png_image(&raw)
                .ok_or_else(|| error("Choose a static PNG up to 4096 × 4096 pixels."))?,
        ),
        _ => return Err(error("Choose an audio or image slot.")),
    };
    if bytes.len() as u64 > MAX_GOOF_ASSET_BYTES {
        return Err(error("The converted file exceeds 8 MiB."));
    }
    let mut items = library(core)?;
    let hash = fingerprint_bytes(&bytes);
    let file = path(core, &hash)?;
    if let Some(item) = items.iter().find(|i| i.asset.hash == hash) {
        write_atomic(&file, &bytes)?;
        return Ok(item.clone());
    }
    let total: u64 = items.iter().map(|i| i.asset.bytes).sum();
    if items.len() >= MAX_ITEMS || total + bytes.len() as u64 > MAX_TOTAL {
        return Err(error(
            "The local media library is full (64 files or 128 MiB).",
        ));
    }
    let name = source
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .chars()
        .filter(|c| !c.is_control())
        .take(32)
        .collect();
    let item = Item {
        name,
        asset: BootAsset {
            mime: mime.into(),
            bytes: bytes.len() as u64,
            sha256: hash.clone(),
            hash,
        },
    };
    write_atomic(&file, &bytes)?;
    items.insert(0, item.clone());
    core.storage().set_setting(
        INDEX,
        &serde_json::to_string(&items).map_err(|_| error("Could not save library."))?,
    )?;
    Ok(item)
}

// Re-encode just the pixels or samples; ancillary chunks can contain personal metadata.
fn png_image(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let info = reader.info();
    if info.width > 4096 || info.height > 4096 || info.animation_control.is_some() {
        return None;
    }
    let mut pixels = vec![0; reader.output_buffer_size()?];
    let frame = reader.next_frame(&mut pixels).ok()?;
    reader.finish().ok()?;
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, frame.width, frame.height);
    encoder.set_color(frame.color_type);
    encoder.set_depth(frame.bit_depth);
    let mut writer = encoder.write_header().ok()?;
    writer
        .write_image_data(&pixels[..frame.buffer_size()])
        .ok()?;
    writer.finish().ok()?;
    Some(out)
}

fn wav(bytes: &[u8]) -> Option<Vec<u8>> {
    let size = |b: &[u8]| u32::from_le_bytes(b.try_into().unwrap_or_default()) as usize;
    if bytes.get(..4)? != b"RIFF"
        || bytes.get(8..12)? != b"WAVE"
        || size(&bytes[4..8]) != bytes.len() - 8
    {
        return None;
    }
    let mut rest = &bytes[12..];
    let (mut format, mut samples) = (None, None);
    while !rest.is_empty() {
        let n = size(rest.get(4..8)?);
        let chunk = rest.get(8..)?.get(..n)?;
        match &rest[..4] {
            b"fmt " if format.is_none() => format = Some(chunk.get(..16)?),
            b"data" if samples.is_none() => samples = Some(chunk),
            b"fmt " | b"data" => return None,
            _ => {}
        }
        rest = rest.get(8..)?.get(n + (n % 2)..)?;
    }
    let (fmt, data) = (format?, samples?);
    let channels = u16::from_le_bytes([fmt[2], fmt[3]]);
    let rate = size(&fmt[4..8]);
    if fmt[..2] != [1, 0]
        || !matches!(channels, 1 | 2)
        || !(8000..=96000).contains(&rate)
        || fmt[14..] != [16, 0]
        || data.is_empty()
        || !data.len().is_multiple_of(usize::from(channels) * 2)
    {
        return None;
    }
    let mut out = b"RIFF".to_vec();
    out.extend(((36 + data.len()) as u32).to_le_bytes());
    out.extend(b"WAVEfmt \x10\0\0\0");
    out.extend(&fmt[..8]);
    out.extend(((rate as u32) * u32::from(channels) * 2).to_le_bytes());
    out.extend((channels * 2).to_le_bytes());
    out.extend([16, 0]);
    out.extend(b"data");
    out.extend((data.len() as u32).to_le_bytes());
    out.extend(data);
    Some(out)
}
