//! Streamer media is copied into the profile, separate from the signed package and shared asset catalog.
use super::*;
use crate::goofs::error::Cause;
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

#[track_caller]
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

pub(super) fn path(core: &AppCore, hash: &str) -> GoofResult<PathBuf> {
    if !is_sha256_digest(hash) {
        return Err(error("Invalid media ID."));
    }
    resolve_confined(&core.paths().root, &format!("studio-media/{hash}"))
}

pub(crate) fn read(core: &AppCore, asset: &BootAsset) -> GoofResult<Vec<u8>> {
    let bytes = read_bounded(&path(core, &asset.hash)?, MAX_GOOF_ASSET_BYTES)
        .map_err(|_| error("Media is missing. Import the file again in Configure."))?;
    let signature = match asset.mime.as_str() {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "audio/wav" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE"),
        _ => false,
    };
    if !signature || bytes.len() as u64 != asset.bytes || fingerprint_bytes(&bytes) != asset.hash {
        return Err(error(
            "Media changed. Import the original file again in Configure.",
        ));
    }
    Ok(bytes)
}

pub(super) fn import(core: &AppCore, source: &Path, group: &str) -> GoofResult<Item> {
    let invalid = "Choose a regular file on this computer.";
    if !source.is_absolute() {
        return Err(error(invalid).with_cause(Cause::NotRegularFile));
    }
    let metadata = source
        .symlink_metadata()
        .map_err(|e| error(invalid).with_cause(Cause::io(e.kind())))?;
    if !metadata.is_file() {
        return Err(error(invalid).with_cause(Cause::NotRegularFile));
    }
    let raw = read_bounded(source, MAX_GOOF_ASSET_BYTES).map_err(|e| {
        let cause = match e.tag.as_str() {
            "too_large" => Cause::InputExceeds8Mib,
            _ => e.cause.unwrap_or(Cause::FileReadFailed),
        };
        error("Choose a readable file up to 8 MiB.").with_cause(cause)
    })?;
    let (mime, bytes) = match group {
        "audio" => (
            "audio/wav",
            wav(&raw).ok_or_else(|| {
                let cause = if raw.starts_with(b"RIFF") {
                    Cause::WavConversionFailed
                } else if raw.starts_with(b"ID3") || raw.first() == Some(&0xff) && raw.get(1).is_some_and(|b| b & 0xe0 == 0xe0) {
                    Cause::Mp3ConversionFailed
                } else {
                    Cause::UnsupportedAudioFormat
                };
                error("Choose a mono or stereo MP3 or 16-bit PCM WAV that fits in 8 MiB after decoding.").with_cause(cause)
            })?,
        ),
        "image" => ("image/png", png_image(&raw)?),
        _ => return Err(error("Choose an audio or image slot.").with_cause(Cause::InvalidSlot)),
    };
    if bytes.len() as u64 > MAX_GOOF_ASSET_BYTES {
        return Err(error("The converted file exceeds 8 MiB.").with_cause(Cause::OutputExceeds8Mib));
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
const MAX_IMAGE_DIMENSION: u32 = 4096;
const MAX_IMAGE_PIXELS: u64 = 4096 * 4096;
const MAX_DECODED_IMAGE: usize = (MAX_IMAGE_PIXELS as usize) * 4;
const MAX_OUTPUT: usize = MAX_GOOF_ASSET_BYTES as usize;
const WAV_HEADER_BYTES: usize = 44;
const MAX_PCM_SAMPLES: usize = (MAX_OUTPUT - WAV_HEADER_BYTES) / 2;

fn png_image(bytes: &[u8]) -> GoofResult<Vec<u8>> {
    let invalid =
        |cause| error("Choose a static PNG or JPEG up to 4096 × 4096 pixels.").with_cause(cause);
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return png_bytes(bytes).ok_or_else(|| invalid(Cause::PngConversionFailed));
    }
    if bytes.starts_with(&[0xFF, 0xD8]) {
        return jpeg_image(bytes).ok_or_else(|| invalid(Cause::JpegConversionFailed));
    }
    Err(invalid(Cause::UnsupportedImageFormat))
}

fn image_dimensions_ok(width: u32, height: u32) -> bool {
    width > 0
        && height > 0
        && width <= MAX_IMAGE_DIMENSION
        && height <= MAX_IMAGE_DIMENSION
        && u64::from(width) * u64::from(height) <= MAX_IMAGE_PIXELS
}

struct LimitedWriter<'a> {
    out: &'a mut Vec<u8>,
    limit: usize,
}

impl std::io::Write for LimitedWriter<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if self
            .out
            .len()
            .checked_add(buf.len())
            .is_none_or(|n| n > self.limit)
        {
            return Err(std::io::Error::other("media size limit"));
        }
        self.out.extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn encode_png(
    width: u32,
    height: u32,
    color: png::ColorType,
    depth: png::BitDepth,
    pixels: &[u8],
) -> Option<Vec<u8>> {
    if width == 0 || height == 0 {
        return None;
    }
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(
            LimitedWriter {
                out: &mut out,
                limit: MAX_OUTPUT,
            },
            width,
            height,
        );
        encoder.set_color(color);
        encoder.set_depth(depth);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(pixels).ok()?;
        writer.finish().ok()?;
    }
    Some(out)
}

fn png_bytes(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let info = reader.info();
    if !image_dimensions_ok(info.width, info.height) || info.animation_control.is_some() {
        return None;
    }
    let size = reader.output_buffer_size()?;
    if size == 0 || size > MAX_DECODED_IMAGE {
        return None;
    }
    let mut pixels = vec![0; size];
    let frame = reader.next_frame(&mut pixels).ok()?;
    reader.finish().ok()?;
    let used = frame.buffer_size();
    if used > pixels.len() || used > MAX_DECODED_IMAGE {
        return None;
    }
    encode_png(
        frame.width,
        frame.height,
        frame.color_type,
        frame.bit_depth,
        &pixels[..used],
    )
}

fn jpeg_image(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut decoder = jpeg_decoder::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_max_decoding_buffer_size(MAX_DECODED_IMAGE);
    decoder.read_info().ok()?;
    let info = decoder.info()?;
    let width = u32::from(info.width);
    let height = u32::from(info.height);
    if !image_dimensions_ok(width, height) {
        return None;
    }
    let pixels = decoder.decode().ok()?;
    let expected = (width as usize)
        .checked_mul(height as usize)?
        .checked_mul(info.pixel_format.pixel_bytes())?;
    if pixels.len() != expected || expected > MAX_DECODED_IMAGE {
        return None;
    }
    match info.pixel_format {
        jpeg_decoder::PixelFormat::L8 => encode_png(
            width,
            height,
            png::ColorType::Grayscale,
            png::BitDepth::Eight,
            &pixels,
        ),
        jpeg_decoder::PixelFormat::L16 => {
            let mut gray = Vec::with_capacity((width as usize).checked_mul(height as usize)?);
            for sample in pixels.as_chunks::<2>().0 {
                gray.push((u16::from_ne_bytes(*sample) >> 8) as u8);
            }
            encode_png(
                width,
                height,
                png::ColorType::Grayscale,
                png::BitDepth::Eight,
                &gray,
            )
        }
        jpeg_decoder::PixelFormat::RGB24 => encode_png(
            width,
            height,
            png::ColorType::Rgb,
            png::BitDepth::Eight,
            &pixels,
        ),
        jpeg_decoder::PixelFormat::CMYK32 => {
            let mut rgb = Vec::with_capacity(
                (width as usize)
                    .checked_mul(height as usize)?
                    .checked_mul(3)?,
            );
            for pixel in pixels.as_chunks::<4>().0 {
                let k = u32::from(255 - pixel[3]);
                rgb.push(((u32::from(255 - pixel[0]) * k + 127) / 255) as u8);
                rgb.push(((u32::from(255 - pixel[1]) * k + 127) / 255) as u8);
                rgb.push(((u32::from(255 - pixel[2]) * k + 127) / 255) as u8);
            }
            encode_png(
                width,
                height,
                png::ColorType::Rgb,
                png::BitDepth::Eight,
                &rgb,
            )
        }
    }
}

pub(super) fn wav(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.starts_with(b"RIFF") {
        return wav_pcm(bytes);
    }
    mp3_wav(bytes)
}

fn trim_mp3_tags(mut bytes: &[u8]) -> Option<&[u8]> {
    while bytes.starts_with(b"ID3") {
        if bytes.len() < 10 || bytes[3] == 0xFF || bytes[4] == 0xFF {
            return None;
        }
        let size_bytes = &bytes[6..10];
        if size_bytes.iter().any(|b| b & 0x80 != 0) {
            return None;
        }
        let size = (usize::from(size_bytes[0]) << 21)
            | (usize::from(size_bytes[1]) << 14)
            | (usize::from(size_bytes[2]) << 7)
            | usize::from(size_bytes[3]);
        let footer = if bytes[5] & 0x10 != 0 { 10 } else { 0 };
        let total = 10usize.checked_add(size)?.checked_add(footer)?;
        if total > bytes.len() {
            return None;
        }
        bytes = &bytes[total..];
    }
    loop {
        let len = bytes.len();
        if len >= 128 && &bytes[len - 128..len - 125] == b"TAG" {
            bytes = &bytes[..len - 128];
            continue;
        }
        if len >= 32 && &bytes[len - 32..len - 24] == b"APETAGEX" {
            let footer = &bytes[len - 32..];
            let version = u32::from_le_bytes([footer[8], footer[9], footer[10], footer[11]]);
            let size =
                u32::from_le_bytes([footer[12], footer[13], footer[14], footer[15]]) as usize;
            let flags = u32::from_le_bytes([footer[20], footer[21], footer[22], footer[23]]);
            if matches!(version, 1000 | 2000) {
                let header = if version == 2000 && flags & 0x8000_0000 != 0 {
                    32
                } else {
                    0
                };
                if let Some(total) = size.checked_add(header)
                    && total >= 32
                    && total <= len
                {
                    bytes = &bytes[..len - total];
                    continue;
                }
            }
        }
        break;
    }
    Some(bytes)
}

fn mp3_frame_length(header: u32) -> Option<(usize, u32, bool)> {
    if header & 0xFFE0_0000 != 0xFFE0_0000 {
        return None;
    }
    let version = (header >> 19) & 3;
    let layer = (header >> 17) & 3;
    let bitrate_index = ((header >> 12) & 0xF) as usize;
    let sample_index = ((header >> 10) & 3) as usize;
    if version == 1 || layer != 1 || bitrate_index == 0 || bitrate_index == 15 || sample_index == 3
    {
        return None;
    }
    let mpeg1 = version == 3;
    let bitrate = if mpeg1 {
        [
            0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
        ][bitrate_index]
    } else {
        [
            0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
        ][bitrate_index]
    } * 1000;
    let sample_rate = [44100u32, 48000, 32000][sample_index]
        >> if mpeg1 {
            0
        } else if version == 2 {
            1
        } else {
            2
        };
    let padding = ((header >> 9) & 1) as usize;
    let coefficient = if mpeg1 { 144 } else { 72 };
    let length = (coefficient * bitrate / sample_rate) as usize + padding;
    let mono = ((header >> 6) & 3) == 3;
    Some((length, sample_rate, mono))
}

fn validate_mp3(bytes: &[u8]) -> Option<()> {
    let mut pos = 0usize;
    let mut sample_rate = 0u32;
    let mut mono = false;
    let mut frames = 0usize;
    while pos < bytes.len() {
        if bytes[pos..].iter().all(|b| *b == 0) {
            break;
        }
        let header = u32::from_be_bytes(bytes.get(pos..pos + 4)?.try_into().ok()?);
        let (length, rate, is_mono) = mp3_frame_length(header)?;
        if length < 4 || pos.checked_add(length)? > bytes.len() {
            return None;
        }
        if frames == 0 {
            sample_rate = rate;
            mono = is_mono;
        } else if sample_rate != rate || mono != is_mono {
            return None;
        }
        pos += length;
        frames += 1;
    }
    (frames > 0).then_some(())
}

fn mp3_wav(bytes: &[u8]) -> Option<Vec<u8>> {
    let bytes = trim_mp3_tags(bytes)?;
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] & 0xE0 != 0xE0 {
        return None;
    }
    validate_mp3(bytes)?;
    decode_mp3(bytes)
}

fn decode_mp3(bytes: &[u8]) -> Option<Vec<u8>> {
    use symphonia::core::codecs::audio::AudioDecoderOptions;
    use symphonia::core::formats::probe::Hint;
    use symphonia::core::formats::{FormatOptions, TrackType};
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;

    let mss = MediaSourceStream::new(Box::new(std::io::Cursor::new(bytes)), Default::default());
    let mut hint = Hint::new();
    hint.with_extension("mp3");
    let mut format = symphonia::default::get_probe()
        .probe(
            &hint,
            mss,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .ok()?;
    let (track_id, params) = {
        let track = format.default_track(TrackType::Audio)?;
        let params = track.codec_params.as_ref()?.audio()?.clone();
        (track.id, params)
    };
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(&params, &AudioDecoderOptions::default())
        .ok()?;
    let mut samples = Vec::new();
    let mut rate = 0u32;
    let mut channels = 0u16;
    loop {
        let packet = match format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => break,
            Err(_) => return None,
        };
        if packet.track_id != track_id {
            continue;
        }
        let decoded = decoder.decode(&packet).ok()?;
        let buf_rate = decoded.spec().rate();
        let buf_channels = decoded.spec().channels().count();
        if !matches!(buf_channels, 1 | 2) || !(8000..=96000).contains(&buf_rate) {
            return None;
        }
        let buf_channels = buf_channels as u16;
        if rate == 0 {
            rate = buf_rate;
            channels = buf_channels;
        } else if rate != buf_rate || channels != buf_channels {
            return None;
        }
        let count = decoded.samples_interleaved();
        if count == 0 {
            continue;
        }
        if count % usize::from(buf_channels) != 0 {
            return None;
        }
        let start = samples.len();
        let next_len = start.checked_add(count)?;
        if next_len > MAX_PCM_SAMPLES {
            return None;
        }
        samples.resize(next_len, 0i16);
        decoded.copy_to_slice_interleaved(&mut samples[start..]);
    }
    if samples.is_empty() || rate == 0 || channels == 0 {
        return None;
    }
    pcm_wav(&samples, rate, channels)
}

fn pcm_wav(samples: &[i16], rate: u32, channels: u16) -> Option<Vec<u8>> {
    let data_len = samples.len().checked_mul(2)?;
    if samples.is_empty()
        || !matches!(channels, 1 | 2)
        || !(8000..=96000).contains(&rate)
        || data_len > MAX_OUTPUT - WAV_HEADER_BYTES
    {
        return None;
    }
    let mut out = wav_header(data_len, rate, channels);
    for sample in samples {
        out.extend_from_slice(&sample.to_le_bytes());
    }
    Some(out)
}

fn wav_header(data_len: usize, rate: u32, channels: u16) -> Vec<u8> {
    let mut out = Vec::with_capacity(WAV_HEADER_BYTES + data_len);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&((36 + data_len) as u32).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt \x10\0\0\0");
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * u32::from(channels) * 2).to_le_bytes());
    out.extend_from_slice(&(channels * 2).to_le_bytes());
    out.extend_from_slice(&[16, 0]);
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data_len as u32).to_le_bytes());
    out
}

fn wav_pcm(bytes: &[u8]) -> Option<Vec<u8>> {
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
    let mut out = wav_header(data.len(), rate as u32, channels);
    out.extend_from_slice(data);
    Some(out)
}
