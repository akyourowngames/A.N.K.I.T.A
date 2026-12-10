// G.711 µ-law and PCM helpers for the call audio path. Pure functions so the
// wire format is tested without a media stack.
export const ULAW_SAMPLE_RATE = 8000; // Hz: PCMU's fixed clock rate.
export const ULAW_FRAME_SAMPLES = 160; // Samples per 20 ms RTP packet.
export const ULAW_FRAME_BYTES = ULAW_FRAME_SAMPLES; // One byte per sample.

const BIAS = 0x84, CLIP = 0x7f7f;

export function encodeUlaw(samples) {
  const out = Buffer.alloc(samples.length);
  for (let i = 0; i < samples.length; i++) {
    let sample = samples[i];
    let sign = 0;
    if (sample < 0) { sample = -sample; sign = 0x80; }
    if (sample > CLIP) sample = CLIP;
    sample += BIAS;
    let exponent = 7;
    for (let mask = 0x4000; (sample & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
    const mantissa = (sample >> (exponent + 3)) & 0x0f;
    out[i] = ~(sign | (exponent << 4) | mantissa) & 0xff;
  }
  return out;
}

export function decodeUlaw(bytes) {
  const out = new Int16Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    const byte = ~bytes[i] & 0xff;
    const sign = byte & 0x80 ? -1 : 1;
    const exponent = (byte >> 4) & 0x07;
    const mantissa = byte & 0x0f;
    out[i] = sign * (((mantissa << 3) + BIAS) << exponent) - sign * BIAS;
  }
  return out;
}

/** 16-bit mono PCM WAV at the µ-law rate, for the existing Sarvam STT path. */
export function pcmToWav(pcm, sampleRate = ULAW_SAMPLE_RATE) {
  const data = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export function rms(samples) {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** Split PCM into 20 ms µ-law packets; the caller paces them. */
export function ulawFrames(pcm) {
  const samples = Buffer.isBuffer(pcm) ? new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2)) : pcm;
  const frames = [];
  for (let offset = 0; offset < samples.length; offset += ULAW_FRAME_SAMPLES) {
    frames.push(encodeUlaw(samples.subarray(offset, Math.min(offset + ULAW_FRAME_SAMPLES, samples.length))));
  }
  return frames;
}
