import { maxDuration, maxSteps, maxVideo } from './limits.mjs';

// v1 = 8-byte magic, big-endian manifest length, 32-byte SHA-256 of
// canonical UTF-8 JSON, manifest, original WebM bytes. No paths or archives.
// These checks detect damage, not the identity of the person who made a file.
const utf8 = new TextEncoder();
const magic = utf8.encode('CMPCAP01');
const headerSize = 44;
const maxManifest = 256 * 1024;
const blockSize = 4 * 1024 * 1024;
const invalid = 'Choose a complete .pcmrpcap file saved by Companion Capture.';
const damaged = 'The capture changed or is incomplete. Save it again from the recorder.';
const assert = (condition, message = invalid) => {
  if (!condition) throw Error(message);
};

function exact(value, keys) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function printable(text, limit, multiline) {
  return (
    typeof text === 'string' &&
    text.length <= limit &&
    !/[\p{C}\p{Z}]/u.test(text.replace(multiline ? /[ \n]/g : / /g, ''))
  );
}

export function timedSteps(starts, duration) {
  const steps = starts
    .filter((at) => at < duration)
    .map((from, i, all) => ({
      from,
      to: all[i + 1] ?? duration,
      title: 'Step ' + (i + 1),
      caption: '',
    }));
  validateSteps(steps, duration);
  return steps;
}

export function splitAt(steps, at, duration) {
  validateSteps(steps, duration);
  assert(steps.length < maxSteps, 'A recording holds up to 40 steps.');
  assert(
    Number.isSafeInteger(at) && at >= 0 && at < duration && !steps.some((step) => step.from === at),
    'Move the playhead to a new start inside the recording.',
  );
  const next = steps.map((step) => ({ ...step }));
  const index = next.filter((step) => step.from < at).length;
  const previous = next[index - 1];
  const inside = previous && at < previous.to;
  const to = inside ? previous.to : (next[index]?.from ?? duration);
  if (inside) previous.to = at;
  next.splice(index, 0, { from: at, to, title: 'New step', caption: '' });
  return next;
}

export function validateSteps(steps, duration) {
  assert(
    Number.isSafeInteger(duration) && duration > 0 && duration <= maxDuration,
    'Use a recording up to 20 minutes long.',
  );
  assert(
    Array.isArray(steps) && steps.length >= 1 && steps.length <= maxSteps,
    'Use 1 to 40 steps.',
  );
  let previous = 0;
  for (const [i, step] of steps.entries()) {
    assert(exact(step, ['from', 'to', 'title', 'caption']));
    const { from, to, title, caption } = step;
    assert(
      Number.isSafeInteger(from) &&
        Number.isSafeInteger(to) &&
        from >= previous &&
        from < to &&
        to <= duration,
      'Check the times for step ' +
        (i + 1) +
        '. Keep each range inside the recording and after the previous one.',
    );
    assert(
      printable(title, 96, false) && title.trim() && printable(caption, 1200, true),
      'Step ' +
        (i + 1) +
        ' needs a printable title up to 96 characters and instructions up to 1,200 characters.',
    );
    previous = to;
  }
}

async function checksum(buffer) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
}

async function videoHashes(input, start, signal, expected) {
  const bytes = input.size - start;
  assert(bytes >= 12 && bytes <= maxVideo, 'Use a WebM video up to 192 MiB.');
  const hashes = [];
  for (let pos = start; pos < input.size; pos += blockSize) {
    signal.throwIfAborted();
    const block = await input.slice(pos, Math.min(pos + blockSize, input.size)).arrayBuffer();
    signal.throwIfAborted();
    if (pos === start) {
      const prefix = new Uint8Array(block, 0, Math.min(128, block.byteLength));
      const kind = [0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d];
      assert(
        new DataView(block).getUint32(0) === 0x1a45dfa3 &&
          prefix.some((_, at) => kind.every((byte, i) => byte === prefix[at + i])),
        'The capture must contain a WebM recording.',
      );
    }
    const digest = await checksum(block);
    const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
    if (expected) assert(hex === expected[hashes.length], damaged);
    hashes.push(hex);
  }
  signal.throwIfAborted();
  return hashes;
}

function manifest(duration, bytes, parts, steps) {
  return utf8.encode(
    JSON.stringify({
      duration,
      bytes,
      parts,
      steps: steps.map(({ from, to, title, caption }) => ({ from, to, title, caption })),
    }),
  );
}

export async function writeCapture(video, duration, steps, signal) {
  signal.throwIfAborted();
  const copy = structuredClone(steps);
  validateSteps(copy, duration);
  assert(video.type === 'video/webm');
  const parts = await videoHashes(video, 0, signal);
  const json = manifest(duration, video.size, parts, copy);
  assert(json.byteLength <= maxManifest);
  const header = new Uint8Array(headerSize);
  header.set(magic);
  new DataView(header.buffer).setUint32(8, json.byteLength);
  header.set(await checksum(json), 12);
  signal.throwIfAborted();
  return new Blob([header, json, video], { type: 'application/octet-stream' });
}

export async function readCapture(file, signal) {
  signal.throwIfAborted();
  assert(file.size > headerSize && file.size <= headerSize + maxManifest + maxVideo);
  const header = new Uint8Array(await file.slice(0, headerSize).arrayBuffer());
  assert(magic.every((byte, n) => header[n] === byte));
  const length = new DataView(header.buffer).getUint32(8);
  const start = headerSize + length;
  assert(length > 0 && length <= maxManifest && start < file.size && file.size - start <= maxVideo);
  signal.throwIfAborted();
  const json = await file.slice(headerSize, start).arrayBuffer();
  const hash = await checksum(json);
  assert(
    hash.every((byte, n) => header[n + 12] === byte),
    damaged,
  );
  let data;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
  } catch {
    throw Error(invalid);
  }
  assert(exact(data, ['duration', 'bytes', 'parts', 'steps']));
  const { duration, bytes, parts, steps } = data;
  assert(
    bytes === file.size - start &&
      Array.isArray(parts) &&
      parts.length === Math.ceil(bytes / blockSize) &&
      parts.every((key) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)),
  );
  validateSteps(steps, duration);
  // Canonical bytes also reject duplicate fields and ambiguous encodings.
  const canonical = manifest(duration, bytes, parts, steps);
  assert(
    canonical.length === length && new Uint8Array(json).every((byte, n) => byte === canonical[n]),
  );
  await videoHashes(file, start, signal, parts);
  const video = new File([file.slice(start)], 'companion.webm', { type: 'video/webm' });
  return { video, duration, steps };
}
