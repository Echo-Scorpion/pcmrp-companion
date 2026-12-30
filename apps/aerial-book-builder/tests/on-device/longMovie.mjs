// Generated offline. Reuse encoded keyframes and silent Opus packets so the
// full test clock needs neither live capture nor a 20-minute recording wait.
import { writeCapture } from '../../../companion-capture/format.mjs';
import { clipInfo, element } from '../../src/service/procedureMediaStudio/webm';

const width = 160,
  height = 96;
const utf8 = new TextEncoder();
const byte = (...n) => new Uint8Array(n);
function uint(n) {
  const a = new Uint8Array(4);
  new DataView(a.buffer).setUint32(0, n);
  return a;
}
function data(chunk) {
  const bytes = new Uint8Array(chunk.byteLength);
  chunk.copyTo(bytes);
  return bytes;
}

async function pictures() {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  const frames = [];
  const encoder = new VideoEncoder({
    output: (chunk) => frames.push(data(chunk)),
    error: (e) => {
      throw e;
    },
  });
  try {
    encoder.configure({
      codec: 'vp8',
      width,
      height,
      framerate: 1,
      bitrate: 50_000,
      hardwareAcceleration: 'prefer-software',
    });
    for (const [i, color] of ['#16356b', '#116549', '#ec9d62'].entries()) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = 'white';
      ctx.fillText('Example ' + (i + 1), 12, 36);
      const frame = new VideoFrame(c, { timestamp: i * 1e6, duration: 1e6 });
      encoder.encode(frame, { keyFrame: true });
      frame.close();
    }
    await encoder.flush();
    return frames;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
}

async function speech(pcm) {
  const samples = new Int16Array(Uint8Array.from(atob(pcm), (c) => c.charCodeAt(0)).buffer);
  if (samples.length >= 18 * 16000) throw Error('Use the short generated example.');
  const packets = [];
  let header;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig?.description) header = new Uint8Array(meta.decoderConfig.description);
      packets.push(data(chunk));
    },
    error: (e) => {
      throw e;
    },
  });
  try {
    encoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 32000 });
    const raw = new Int16Array(960);
    // One second of silence at the start and at least one at the end.
    for (let i = 0; i < 1000; i++) {
      for (let s = 0; s < 320; s++) {
        const value = samples[(i - 50) * 320 + s] ?? 0;
        raw[3 * s] = raw[3 * s + 1] = raw[3 * s + 2] = value;
      }
      const frame = new AudioData({
        format: 's16',
        sampleRate: 48000,
        numberOfFrames: 960,
        numberOfChannels: 1,
        timestamp: i * 20000,
        data: raw,
      });
      encoder.encode(frame);
      frame.close();
      if (i % 64 === 63) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await encoder.flush();
    if (!header || packets.length < 1000) throw Error('WebCodecs did not return Opus packets.');
    return { header, packets };
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
}

function tracks(opus) {
  const rate = new Uint8Array(8);
  new DataView(rate.buffer).setFloat64(0, 48000);
  const track = (n, codec, ...fields) =>
    element(
      0xae,
      element(0xd7, byte(n)),
      element(0x73c5, byte(n)),
      element(0x83, byte(n)),
      element(0x86, utf8.encode(codec)),
      ...fields,
    );
  return element(
    0x1654ae6b,
    track(
      1,
      'V_VP8',
      element(0x23e383, uint(1e9)),
      element(0xe0, element(0xb0, byte(width)), element(0xba, byte(height))),
    ),
    track(
      2,
      'A_OPUS',
      element(0x63a2, opus),
      element(0x56aa, uint(6_500_000)),
      element(0x56bb, uint(80_000_000)),
      element(0xe1, element(0xb5, rate), element(0x9f, byte(1))),
    ),
  );
}

const duration = 1_200_000;
const narrations = [0, 588_000, 1_176_000];
const block = (track, ms, bytes) =>
  element(0xa3, byte(0x80 | track, ms >> 8, ms & 255, 0x80), bytes);

async function movie(pcm) {
  const frames = await pictures();
  const { packets, header } = await speech(pcm);
  const webmHeader = element(
    0x1a45dfa3,
    byte(0x42, 0x82, 0x84, ...utf8.encode('webm')),
    element(0x4287, byte(4)),
    element(0x4285, byte(2)),
  );
  const prefix = [clipInfo(duration), tracks(header)];
  const cues = [];
  let position = prefix[0].length + prefix[1].length;
  const clusters = [];
  for (let start = 0; start < duration; start += 4000) {
    const blocks = [];
    const index = narrations.findLastIndex((at) => at <= start);
    for (let t = 0; t < 4000; t += 20) {
      if (!(t % 1000)) blocks.push(block(1, t, frames[index]));
      const packet = packets[(start + t - narrations[index]) / 20] ?? packets[20];
      blocks.push(block(2, t, packet));
    }
    const cluster = element(0x1f43b675, element(0xe7, uint(start)), ...blocks);
    cues.push(
      element(
        0xbb,
        element(0xb3, uint(start)),
        element(0xb7, element(0xf7, byte(1)), element(0xf1, uint(position))),
      ),
    );
    clusters.push(cluster);
    position += cluster.length;
  }
  const segment = element(0x18538067, ...prefix, ...clusters, element(0x1c53bb6b, ...cues));
  return new Blob([webmHeader, segment], { type: 'video/webm' });
}

export async function longCapture(input, pcm) {
  const video = await movie(pcm);
  const cues = [
    { from: 0, to: duration, title: 'Extension mark', caption: 'Preserve until review.' },
  ];
  const capture = await writeCapture(video, duration, cues, new AbortController().signal);
  const files = new DataTransfer();
  files.items.add(new File([capture], 'example.pcmrpcap', { type: capture.type }));
  input.files = files.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}
