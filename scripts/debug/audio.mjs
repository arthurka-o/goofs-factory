import { readFileSync } from "node:fs";

function round(value, digits) {
  return Number(Number(value).toFixed(digits));
}

export function parseWav(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input ?? []);
  if (buffer.length < 12 || buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
    return { valid: false, reason: "not a RIFF/WAVE file" };
  }
  let formatTag = null;
  let channels = null;
  let sampleRate = null;
  let bitsPerSample = null;
  let data = null;
  const chunks = [];
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    chunks.push(id);
    if (id === "fmt ") {
      if (size < 16 || body + 16 > buffer.length) return { valid: false, reason: "truncated fmt chunk" };
      formatTag = buffer.readUInt16LE(body);
      channels = buffer.readUInt16LE(body + 2);
      sampleRate = buffer.readUInt32LE(body + 4);
      bitsPerSample = buffer.readUInt16LE(body + 14);
      if (formatTag === 0xfffe && size >= 40 && body + 26 <= buffer.length) {
        formatTag = buffer.readUInt16LE(body + 24);
      }
    } else if (id === "data") {
      const end = Math.min(buffer.length, body + size);
      data = buffer.subarray(body, end);
    }
    offset = body + size + (size % 2);
  }
  if (formatTag === null || channels === null || sampleRate === null || bitsPerSample === null) {
    return { valid: false, reason: "missing fmt chunk" };
  }
  if (!data) return { valid: false, reason: "missing data chunk" };
  if (![1, 3].includes(formatTag)) return { valid: false, reason: "unsupported WAV format " + formatTag };
  if (formatTag === 1 && ![8, 16, 24, 32].includes(bitsPerSample)) {
    return { valid: false, reason: "unsupported PCM bit depth " + bitsPerSample };
  }
  if (formatTag === 3 && bitsPerSample !== 32) return { valid: false, reason: "unsupported float bit depth " + bitsPerSample };
  const bytesPerSample = bitsPerSample / 8;
  if (channels < 1 || sampleRate < 1) return { valid: false, reason: "invalid channel count or sample rate" };
  const frameBytes = channels * bytesPerSample;
  const frames = Math.floor(data.length / frameBytes);
  const samples = frames * channels;
  let sum = 0;
  let peak = 0;
  let clippedSamples = 0;
  for (let index = 0; index < samples; index += 1) {
    const position = index * bytesPerSample;
    let value;
    if (formatTag === 3) value = data.readFloatLE(position);
    else if (bitsPerSample === 8) value = (data.readUInt8(position) - 128) / 128;
    else if (bitsPerSample === 16) value = data.readInt16LE(position) / 32768;
    else if (bitsPerSample === 24) {
      const raw = data.readUInt8(position) | (data.readUInt8(position + 1) << 8) | (data.readInt8(position + 2) << 16);
      value = raw / 8388608;
    } else value = data.readInt32LE(position) / 2147483648;
    const magnitude = Math.abs(value);
    if (magnitude > peak) peak = magnitude;
    if (magnitude >= 0.999) clippedSamples += 1;
    sum += value * value;
  }
  const rms = samples ? Math.sqrt(sum / samples) : 0;
  return {
    valid: true,
    format: formatTag === 3 ? "float" : "pcm",
    channels,
    sampleRate,
    bitsPerSample,
    dataBytes: data.length,
    frames,
    samples,
    durationSec: round(frames / sampleRate, 4),
    rms: Math.round(rms * 32768),
    peak: Math.round(peak * 32768),
    rmsNormalized: round(rms, 6),
    peakNormalized: round(peak, 6),
    chunks,
    clippedSamples,
    clipped: clippedSamples > 0,
    silent: peak * 32768 < 50,
  };
}

export function readWavFile(path) {
  return parseWav(readFileSync(path));
}
