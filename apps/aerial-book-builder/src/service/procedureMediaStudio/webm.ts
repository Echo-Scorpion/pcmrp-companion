// A finalized, video-only WebM for the procedure service. Browser MediaRecorder
// emits streaming WebM with unknown segment sizes and often no Duration.
type Bytes = Uint8Array<ArrayBuffer>;

function uint(value: number) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes.subarray(value < 256 ? 3 : value < 65536 ? 2 : value < 16777216 ? 1 : 0);
}

export function element(tag: number, ...payload: Bytes[]) {
  const id = uint(tag);
  const size = payload.reduce((n, part) => n + part.length, 0);
  // Four-byte EBML size with its leading length marker. All payloads fit in 8 MiB.
  const row = new Uint8Array(id.length + 4 + size);
  row.set(id);
  new DataView(row.buffer).setUint32(id.length, 0x10000000 + size);
  let offset = id.length + 4;
  for (const part of payload) {
    row.set(part, offset);
    offset += part.length;
  }
  return row;
}

export function clipInfo(milliseconds: number) {
  const duration = new Uint8Array(8);
  new DataView(duration.buffer).setFloat64(0, milliseconds);
  const app = new TextEncoder().encode('Companion');
  return element(
    0x1549a966,
    element(0x2ad7b1, uint(1_000_000)),
    element(0x4489, duration),
    element(0x4d80, app),
    element(0x5741, app),
  );
}

export function webm(
  chunks: EncodedVideoChunk[],
  width: number,
  height: number,
  milliseconds: number,
) {
  const text = new TextEncoder();
  const header = element(
    0x1a45dfa3,
    element(0x4282, text.encode('webm')),
    element(0x4287, uint(2)),
    element(0x4285, uint(2)),
  );
  const info = clipInfo(milliseconds);
  const tracks = element(
    0x1654ae6b,
    element(
      0xae,
      element(0xd7, uint(1)),
      element(0x73c5, uint(1)),
      element(0x83, uint(1)),
      element(0x86, text.encode('V_VP8')),
      element(0xe0, element(0xb0, uint(width)), element(0xba, uint(height))),
    ),
  );
  const clusters: Bytes[] = [];
  const cues: Bytes[] = [];
  let position = info.length + tracks.length;
  for (let i = 0; i < chunks.length; ) {
    const start = Math.round(chunks[i].timestamp / 1000);
    const blocks: Bytes[] = [];
    do {
      const chunk = chunks[i++];
      const bytes = new Uint8Array(chunk.byteLength + 4);
      bytes[0] = 0x81; // Track 1, signed cluster-relative time in ms, then key flag.
      new DataView(bytes.buffer).setInt16(1, Math.round(chunk.timestamp / 1000) - start);
      bytes[3] = chunk.type === 'key' ? 0x80 : 0;
      chunk.copyTo(bytes.subarray(4));
      blocks.push(element(0xa3, bytes));
    } while (i < chunks.length && chunks[i].type !== 'key');
    const cluster = element(0x1f43b675, element(0xe7, uint(start)), ...blocks);
    clusters.push(cluster);
    cues.push(
      element(
        0xbb,
        element(0xb3, uint(start)),
        element(0xb7, element(0xf7, uint(1)), element(0xf1, uint(position))),
      ),
    );
    position += cluster.length;
  }
  const segment = element(0x18538067, info, tracks, ...clusters, element(0x1c53bb6b, ...cues));
  return new File([header, segment], 'procedure.webm', { type: 'video/webm' });
}
