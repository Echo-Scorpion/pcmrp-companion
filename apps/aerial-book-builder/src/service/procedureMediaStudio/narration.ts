// Only the editor's own silent VP8 or narrated VP8/Opus recorder enters this path.
// WebView2 can leave the Segment and Clusters open and omit Duration. Rebox
// these elements without decoding, synthesizing or re-encoding any packet.
import { UiFailure } from '../interfaceLanguage/issue';
import { recordingLimit } from './capture';
import { clipInfo, element } from './webm';

type Bytes = Uint8Array<ArrayBuffer>;
type Field = { id: number; data: Bytes };
const segment = 0x18538067;
const cluster = 0x1f43b675;
const info = 0x1549a966;
const tracks = 0x1654ae6b;
const invalid =
  'The recording needs both a picture and microphone audio. Discard it and record again.';
const tooLong = 'Record a shorter demonstration, under 60 seconds and up to 8 MiB.';

function check(ok: unknown): asserts ok {
  if (!ok) throw new UiFailure(invalid);
}

function unsigned(bytes: Bytes) {
  check(bytes.length > 0 && bytes.length <= 8);
  return bytes.reduce((n, byte) => n * 256 + byte, 0);
}

// Read one EBML identifier and its variable-width size (RFC 8794).
function header(data: Bytes, offset: number) {
  const idWidth = Math.clz32(data[offset]) - 23;
  check(idWidth <= 4);
  const id = unsigned(data.subarray(offset, offset + idWidth));
  offset += idWidth;
  const width = Math.clz32(data[offset]) - 23;
  const start = offset + width;
  check(width <= 8 && start <= data.length);
  const mask = (1 << (8 - width)) - 1;
  let size = data[offset] & mask;
  let unknown = size === mask;
  for (let i = offset + 1; i < start; i++) {
    size = size * 256 + data[i];
    unknown &&= data[i] === 255;
  }
  check(unknown || size <= data.length - start);
  return { id, start, end: unknown ? null : start + size };
}

// Stop only on a sibling element boundary. An encoded packet can itself
// contain the byte sequence for Cluster, so searching raw bytes is unsafe.
function clusterEnd(data: Bytes, offset: number) {
  let count = 0;
  while (offset < data.length) {
    const next = header(data, offset);
    if ([cluster, 0x1c53bb6b, 0x1254c367].includes(next.id)) break;
    check(next.end !== null && ++count <= 10_000);
    offset = next.end;
  }
  return offset;
}

function fields(data: Bytes, parent?: number) {
  const result: Field[] = [];
  for (let at = 0; at < data.length; ) {
    const { id, start, end: declared } = header(data, at);
    let end = declared;
    if (end === null && parent === undefined && id === segment) end = data.length;
    if (end === null && parent === segment && id === cluster) end = clusterEnd(data, start);
    check(end !== null && result.length < (parent === cluster ? 10_000 : 4095));
    result.push({ id, data: data.subarray(start, end) });
    at = end;
  }
  return result;
}

function one(list: Field[], id: number) {
  const matches = list.filter((part) => part.id === id);
  check(matches.length === 1);
  return matches[0].data;
}

function checkTracks(declarations: Bytes, clusters: Bytes[], narrated: boolean) {
  const required = new Set<number>();
  const kinds = new Set<number>();
  for (const field of fields(declarations, tracks)) {
    if (field.id !== 0xae) continue;
    const row = fields(field.data, 0xae);
    const id = unsigned(one(row, 0xd7));
    const type = one(row, 0x83);
    // The signed service recognizes a one-byte WebM video type.
    check(type.length === 1);
    const kind = type[0];
    const codec = new TextDecoder().decode(one(row, 0x86));
    check(id > 0 && id < 127 && !required.has(id) && !kinds.has(kind));
    check((kind === 1 && codec === 'V_VP8') || (kind === 2 && codec === 'A_OPUS'));
    required.add(id);
    kinds.add(kind);
  }
  check(kinds.has(1) && required.size === (narrated ? 2 : 1));
  const missing = new Set(required);
  for (const payload of clusters) {
    for (const field of fields(payload, cluster)) {
      if (field.id !== 0xa3 && field.id !== 0xa0) continue;
      const block = field.id === 0xa3 ? field.data : one(fields(field.data, 0xa0), 0xa1);
      check(block.length > 4 && block[0] >= 0x80);
      const id = block[0] & 0x7f;
      check(required.has(id));
      missing.delete(id);
    }
  }
  check(!missing.size);
}

export function finalizeNarration(file: File, milliseconds: number, signal: AbortSignal) {
  return finalizeRecording(file, milliseconds, signal, true);
}

export async function finalizeSilentCamera(file: File, milliseconds: number, signal: AbortSignal) {
  try {
    return await finalizeRecording(file, milliseconds, signal, false);
  } catch (error) {
    if (error instanceof UiFailure && error.label === invalid)
      throw new UiFailure('Check the silent camera recording and try again.');
    throw error;
  }
}

async function finalizeRecording(
  file: File,
  milliseconds: number,
  signal: AbortSignal,
  narrated: boolean,
) {
  signal.throwIfAborted();
  if (
    file.size > recordingLimit ||
    !Number.isInteger(milliseconds) ||
    milliseconds < 1 ||
    milliseconds >= 60_000
  )
    throw new UiFailure(tooLong);
  const source = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const root = fields(source);
  const ebml = one(root, 0x1a45dfa3);
  check(new TextDecoder().decode(one(fields(ebml, 0x1a45dfa3), 0x4282)) === 'webm');
  const contents = fields(one(root, segment), segment);
  const metadata = fields(one(contents, info), info);
  check(metadata.every((field) => field.id !== 0x2ad7b1 || unsigned(field.data) === 1_000_000));
  const declarations = one(contents, tracks);
  const clusters = contents.filter((part) => part.id === cluster).map((part) => part.data);
  checkTracks(declarations, clusters, narrated);
  const result = new File(
    [
      element(0x1a45dfa3, ebml),
      element(
        segment,
        clipInfo(milliseconds),
        element(tracks, declarations),
        ...clusters.map((data) => element(cluster, data)),
      ),
    ],
    narrated ? 'narrated-demonstration.webm' : 'camera.webm',
    { type: 'video/webm' },
  );
  if (result.size > recordingLimit) throw new UiFailure(tooLong);
  return result;
}
