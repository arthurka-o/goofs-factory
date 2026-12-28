use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use rodio::buffer::SamplesBuffer;
use rodio::{ChannelCount, DeviceSinkBuilder, Player, SampleRate, Source};

use super::{MAX_GOOF_ASSET_BYTES, media};

const LIMIT: usize = 4;

#[derive(Clone, Default)]
pub(crate) struct Audition(Arc<Mutex<Queue>>);

#[derive(Default)]
struct Queue {
    worker: Option<thread::Thread>,
    pending: VecDeque<Cue>,
    reset: bool,
}

struct Cue {
    bytes: Vec<u8>,
    volume: f32,
    sample: bool,
}

impl Audition {
    pub(crate) fn enabled(test_mode: bool) -> bool {
        !test_mode
            || (cfg!(feature = "test-tooling")
                && std::env::var("GOOFS_PREVIEW_AUDIO").as_deref() == Ok("1"))
    }

    fn queue(&self) -> MutexGuard<'_, Queue> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn play(&self, bytes: Vec<u8>, volume: f32, sample: bool) {
        let mut queue = self.queue();
        if sample {
            queue.pending.clear();
            queue.reset = true;
        }
        if queue.pending.len() < LIMIT
            && bytes.len() as u64 <= MAX_GOOF_ASSET_BYTES
            && volume.is_finite()
            && volume > 0.0
        {
            queue.pending.push_back(Cue {
                bytes,
                volume: volume.min(1.0),
                sample,
            });
        }
        if let Some(worker) = &queue.worker {
            worker.unpark();
        } else if !queue.pending.is_empty() {
            let audition = self.clone();
            match thread::Builder::new()
                .name("studio-audio".into())
                .spawn(move || audition.run())
            {
                Ok(handle) => queue.worker = Some(handle.thread().clone()),
                Err(_) => {
                    queue.pending.clear();
                    tracing::warn!("Could not start Studio audio worker");
                }
            }
        }
    }

    pub(crate) fn stop(&self) {
        let mut queue = self.queue();
        queue.pending.clear();
        queue.reset = true;
        if let Some(worker) = &queue.worker {
            worker.unpark();
        }
    }

    fn run(&self) {
        let mut sink = None;
        let mut active: Vec<(Player, Instant)> = Vec::new();
        let mut drain_until = Instant::now();
        loop {
            let now = Instant::now();
            active.retain(|(player, deadline)| !player.empty() && now < *deadline);
            if !active.is_empty() {
                // Leave time for the last device buffer to reach the speakers.
                drain_until = now + Duration::from_millis(200);
            }
            let mut queue = self.queue();
            if std::mem::take(&mut queue.reset) {
                drop(queue);
                active.clear();
                sink = None;
                drain_until = now;
                continue;
            }
            let Some(cue) = queue.pending.pop_front() else {
                if active.is_empty() && now >= drain_until {
                    queue.worker = None;
                    return;
                }
                drop(queue);
                thread::park_timeout(Duration::from_millis(20));
                continue;
            };
            drop(queue);
            if active.len() == LIMIT {
                continue;
            }
            let Some(source) = cue.source() else {
                continue;
            };
            if sink.is_none() {
                let Ok(mut device) = DeviceSinkBuilder::from_default_device().and_then(|builder| {
                    builder
                        .with_error_callback(|_| tracing::warn!("Studio audio output interrupted"))
                        .open_stream()
                }) else {
                    tracing::warn!("Studio audio output unavailable");
                    continue;
                };
                device.log_on_drop(false);
                sink = Some(device);
            }
            if let Some(device) = &sink
                && !self.queue().reset
            {
                let player = Player::connect_new(device.mixer());
                player.set_volume(cue.volume);
                // A disconnected device may stop consuming the source before it empties.
                let timeout = source.total_duration().unwrap_or_default() + Duration::from_secs(1);
                player.append(source);
                active.push((player, Instant::now() + timeout));
                drain_until = Instant::now() + Duration::from_millis(200);
            }
        }
    }
}

impl Cue {
    fn source(&self) -> Option<SamplesBuffer> {
        let wav = media::wav(&self.bytes)?;
        let channels = ChannelCount::new(u16::from_le_bytes(wav[22..24].try_into().ok()?))?;
        let rate = SampleRate::new(u32::from_le_bytes(wav[24..28].try_into().ok()?))?;
        let limit = if self.sample {
            5 * rate.get() as usize * usize::from(channels.get())
        } else {
            usize::MAX
        };
        let samples = wav[44..]
            .as_chunks::<2>()
            .0
            .iter()
            .take(limit)
            .map(|&pair| f32::from(i16::from_le_bytes(pair)) / 32768.0)
            .collect::<Vec<_>>();
        Some(SamplesBuffer::new(channels, rate, samples))
    }
}
