import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { ControlledFile, ControlledContent } from '../generated/types.gen';
import { chunkBytes, documentLimit, isVideo, types } from './formats';

export class ControlledProblem extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

const damaged = 'The original failed verification. No copy was opened.';

export async function videoDigest(
  file: Blob,
  signal?: AbortSignal,
  progress?: (percent: number) => void,
) {
  const hash = sha256.create();
  const step = 2 * 1024 * 1024;
  for (let offset = 0; offset < file.size; offset += step) {
    signal?.throwIfAborted();
    const slice = new Uint8Array(await file.slice(offset, offset + step).arrayBuffer());
    if (slice.length !== Math.min(step, file.size - offset)) throw new ControlledProblem(damaged);
    hash.update(slice);
    progress?.(Math.floor((100 * (offset + slice.length)) / file.size));
  }
  signal?.throwIfAborted();
  return bytesToHex(hash.digest());
}

function decode(reply: ControlledContent, expected: ControlledFile, offset: number) {
  const size = Math.min(chunkBytes, expected.byte_length - offset);
  if (
    reply.offset !== offset ||
    reply.file.sha256 !== expected.sha256 ||
    reply.file.byte_length !== expected.byte_length ||
    reply.file.media_type !== expected.media_type ||
    reply.data_base64.length !== Math.ceil(size / 3) * 4
  )
    throw new ControlledProblem(damaged);
  const bytes = new Uint8Array(size);
  try {
    const binary = atob(reply.data_base64);
    if (binary.length !== size) throw new ControlledProblem(damaged);
    for (let i = 0; i < size; i++) bytes[i] = binary.charCodeAt(i);
  } catch {
    throw new ControlledProblem(damaged);
  }
  return bytes;
}

export function validFile(file: ControlledFile) {
  return (
    types.includes(file.media_type) &&
    Number.isSafeInteger(file.byte_length) &&
    file.byte_length > 0 &&
    (isVideo(file.media_type) || file.byte_length <= documentLimit) &&
    /^[a-f0-9]{64}$/.test(file.sha256)
  );
}

// Response consumes the stream into browser-managed blob storage. The application
// only holds a single signed reply and hash state. No persistent viewer cache.
export async function readStream(
  file: ControlledFile,
  signal: AbortSignal,
  fetchPart: (offset: number) => Promise<ControlledContent>,
  progress?: (percent: number) => void,
) {
  if (!validFile(file)) throw new ControlledProblem(damaged);
  const hash = sha256.create();
  let offset = 0;
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      async pull(controller) {
        signal.throwIfAborted();
        const reply = await fetchPart(offset);
        signal.throwIfAborted();
        const bytes = decode(reply, file, offset);
        hash.update(bytes);
        offset += bytes.length;
        controller.enqueue(bytes);
        progress?.(Math.floor((100 * offset) / file.byte_length));
        if (offset === file.byte_length) controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const result = await new Response(body, { headers: { 'Content-Type': file.media_type } }).blob();
  signal.throwIfAborted();
  if (result.size !== file.byte_length || bytesToHex(hash.digest()) !== file.sha256)
    throw new ControlledProblem(damaged);
  return result;
}
