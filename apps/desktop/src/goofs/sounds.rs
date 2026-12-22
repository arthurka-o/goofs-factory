//! Render declarative cues before playback, sharing the regular audio asset path.

use std::{collections::BTreeSet, f64::consts::TAU, path::Path};

use serde::Deserialize;

use super::{GoofError, GoofResult, fsutil, sidecar_job::BundleArtifact};

const FILE: &str = "sounds.json";
const RATE: usize = 24_000;
const MS: usize = RATE / 1000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Sound {
    pub id: String,
    #[serde(default)]
    seed: u32,
    layers: Vec<Layer>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Layer {
    kind: Kind,
    #[serde(default)]
    at_ms: u16,
    duration_ms: u16,
    hz: Option<f64>,
    end_hz: Option<f64>,
    gain: Option<f64>,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Tone,
    Noise,
    Whoosh,
    Impact,
    Splat,
    Chime,
    Glitch,
}

fn invalid(message: impl Into<Box<str>>) -> GoofError {
    GoofError::new("invalid_sound", message).with_path(FILE)
}

impl Layer {
    fn end(&self) -> usize {
        usize::from(self.at_ms) + usize::from(self.duration_ms)
    }

    fn validate(&self) -> Result<(), &'static str> {
        if self.duration_ms < 10 || self.end() > 3000 {
            return Err("use at least 10 ms and finish within 3000 ms");
        }
        if !(0.0..=1.0).contains(&self.gain.unwrap_or(1.0)) {
            return Err("gain must be 0..1");
        }
        if let Some(hz) = self.hz {
            let max = match self.kind {
                Kind::Tone | Kind::Noise => 8000.,
                Kind::Chime | Kind::Glitch => 2000.,
                Kind::Whoosh | Kind::Impact | Kind::Splat => 500.,
            };
            if !(40.0..=max).contains(&hz) {
                return Err("hz is outside this layer's pitch range");
            }
        }
        if let Some(end) = self.end_hz
            && (!matches!(self.kind, Kind::Tone) || !(40.0..=8000.0).contains(&end))
        {
            return Err("use endHz only on tone layers, 40..8000");
        }
        Ok(())
    }
}

pub(crate) fn load(dir: &Path, artifact: &BundleArtifact) -> GoofResult<Vec<Sound>> {
    let path = fsutil::resolve_confined(dir, FILE)?;
    if !path.try_exists()? {
        return Ok(Vec::new());
    }
    let bytes = fsutil::read_bounded(&path, 32 * 1024)?;
    let sounds: Vec<Sound> = serde_json::from_slice(&bytes).map_err(|e| invalid(e.to_string()))?;
    if !(1..=16).contains(&sounds.len()) {
        return Err(invalid("provide 1..16 sounds"));
    }
    let mut names = BTreeSet::new();
    if let Some(assets) = artifact.assets.as_ref().and_then(|v| v.as_array()) {
        for asset in assets {
            if let Some(path) = asset["path"].as_str().map(Path::new)
                && let Some(stem) = path.file_stem().and_then(|s| s.to_str())
            {
                names.insert(stem);
            }
        }
    }
    let mut work = 0;
    for sound in &sounds {
        if matches!(sound.id.as_str(), "__proto__" | "constructor" | "prototype")
            || sound.id.is_empty()
            || sound.id.len() > 48
            || !sound
                .id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            || !names.insert(&sound.id)
        {
            return Err(invalid(format!(
                "Use a unique cue id distinct from asset names: {}",
                sound.id
            )));
        }
        if !(1..=12).contains(&sound.layers.len()) {
            return Err(invalid(format!("{} needs 1..12 layers", sound.id)));
        }
        for (index, layer) in sound.layers.iter().enumerate() {
            layer
                .validate()
                .map_err(|e| invalid(format!("{} layer {}: {e}", sound.id, index + 1)))?;
            work += usize::from(layer.duration_ms);
        }
    }
    if work > 24000 {
        return Err(invalid("combined layers exceed 24000 ms"));
    }
    Ok(sounds)
}

struct Noise(u32);
impl Noise {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        f64::from(self.0) / 4294967296.
    }
}

fn sweep(out: &mut [f64], from: f64, to: f64, level: f64, decay: f64) {
    let len = out.len() as f64;
    let mut phase = 0.;
    for (i, sample) in out.iter_mut().enumerate() {
        let x = i as f64 / len;
        phase += TAU * (to + (from - to) * (1. - x).powi(3)) / RATE as f64;
        *sample += phase.sin() * level * (-decay * x).exp() * ((1. - x) * 10.).min(1.);
    }
}

fn spray(out: &mut [f64], rng: &mut Noise, low: f64, high: f64, level: f64, swell: bool) {
    let alpha = |hz: f64| 1. - (-TAU * hz / RATE as f64).exp();
    let (a, b) = (alpha(low), alpha(high));
    let (mut slow, mut fast) = (0., 0.);
    let len = out.len() as f64;
    for (i, sample) in out.iter_mut().enumerate() {
        let n = 2. * rng.next() - 1.;
        slow += a * (n - slow);
        fast += b * (n - fast);
        let x = i as f64 / len;
        let envelope = if swell {
            (TAU * 0.5 * x).sin().powi(2)
        } else {
            (-5. * x).exp()
        };
        *sample += level * (fast - slow) * envelope;
    }
}

impl Layer {
    fn mix(&self, out: &mut [f64], rng: &mut Noise) {
        let n = MS * usize::from(self.duration_ms);
        let mut part = vec![0.; n];
        let pitch = |base| self.hz.unwrap_or(base);
        match self.kind {
            Kind::Tone => sweep(
                &mut part,
                pitch(440.),
                self.end_hz.unwrap_or(pitch(440.)),
                0.6,
                1.5,
            ),
            Kind::Noise => spray(
                &mut part,
                rng,
                0.025 * pitch(4000.),
                pitch(4000.),
                1.,
                false,
            ),
            Kind::Whoosh => {
                let f = pitch(240.);
                spray(&mut part, rng, f, 5.6 * f, 0.72, true);
                spray(&mut part[n / 4..], rng, 3.75 * f, 18. * f, 0.19, true);
                sweep(&mut part[n / 6..], 2. * f, 0.6 * f, 0.068, 1.);
            }
            Kind::Impact | Kind::Splat => {
                let f = pitch(78.);
                sweep(&mut part, 3. * f, f, 0.81, 6.);
                sweep(&mut part[..n / 3], 4.9 * f, 1.2 * f, 0.27, 4.);
                spray(&mut part[..n / 5], rng, 490., 8100., 0.72, false);
                spray(&mut part, rng, 120., 1650., 1.3, false);
                if matches!(self.kind, Kind::Splat) {
                    for _ in 0..32 {
                        let start = ((0.02 + rng.next().powi(2) * 0.71) * n as f64) as usize;
                        let end = start + ((0.06 + rng.next() * 0.19) * n as f64) as usize;
                        let hz = (230. + rng.next().powi(2) * 1250.) * (f / 78.).sqrt();
                        let level =
                            (0.08 + 0.18 * rng.next()) * (-1.5 * start as f64 / n as f64).exp();
                        sweep(&mut part[start..end], 0.57 * hz, 1.65 * hz, level, 3.);
                        spray(&mut part[start..end], rng, 700., 3900., 0.18, false);
                    }
                }
            }
            Kind::Chime => {
                for (ratio, amp) in [(1., 0.55), (2.01, 0.17), (3.96, 0.08)] {
                    let hz = pitch(660.) * ratio;
                    sweep(&mut part, hz, hz, amp, 3. + ratio);
                }
            }
            Kind::Glitch => {
                for slice in part.chunks_mut(24 * MS) {
                    let hz = pitch(300.) * 2_f64.powf((rng.next() * 4.).floor() - 1.);
                    sweep(slice, hz, hz * 0.86, 0.48, 2.);
                    spray(slice, rng, 1000., 6500., 0.35, false);
                }
            }
        }
        let offset = usize::from(self.at_ms) * MS;
        for (i, v) in part.into_iter().enumerate() {
            let attack = i as f64 / MS as f64;
            let release = (n - 1 - i) as f64 / (8 * MS) as f64;
            out[offset + i] += v * self.gain.unwrap_or(1.) * attack.min(release).min(1.);
        }
    }
}

impl Sound {
    pub fn render(&self) -> Vec<u8> {
        let len = self.layers.iter().map(Layer::end).max().unwrap_or_default() * MS;
        let mut mix = vec![0.; len];
        let mut rng = Noise(self.seed);
        for layer in &self.layers {
            layer.mix(&mut mix, &mut rng);
        }
        let size = (len * 2) as u32;
        let mut wav = Vec::with_capacity(44 + len * 2);
        wav.extend(b"RIFF");
        wav.extend((36 + size).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16_u32.to_le_bytes());
        wav.extend(1_u16.to_le_bytes());
        wav.extend(1_u16.to_le_bytes());
        wav.extend((RATE as u32).to_le_bytes());
        wav.extend((2 * RATE as u32).to_le_bytes());
        wav.extend(2_u16.to_le_bytes());
        wav.extend(16_u16.to_le_bytes());
        wav.extend(b"data");
        wav.extend(size.to_le_bytes());
        for v in mix {
            // Fixed headroom preserves quiet layers instead of normalizing every cue to full volume.
            wav.extend(((v.tanh() * 16384.).round() as i16).to_le_bytes());
        }
        wav
    }
}
