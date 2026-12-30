import { Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

type GuideEncoder = {
  input: Writable;
  closed: Promise<void>;
};

// An interrupted pipe can leave a truncated but playable WebM. Require both
// the final write and child close before publishing anything or reusing its path.
function interruptedWrite(error: unknown) {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === 'UNKNOWN' &&
    'syscall' in error &&
    (error.syscall === 'write' || error.syscall === 'writev')
  );
}

function* smallerWrites(frames: readonly Buffer[]) {
  const size = 32 * 1024;
  for (const frame of frames) {
    for (let offset = 0; offset < frame.length; offset += size) {
      yield frame.subarray(offset, offset + size);
    }
  }
}

export async function encodeGuideFrames(frames: readonly Buffer[], start: () => GuideEncoder) {
  // An empty JPEG contributes to the frame count but puts no bytes on the
  // pipe. Even a successful child would then publish a shorter timeline.
  if (!frames.length || frames.some((frame) => frame.length === 0))
    throw new Error('Cannot encode an empty walkthrough or video frame.');
  for (const retry of [false, true]) {
    const { input, closed } = start();
    const source = Readable.from(retry ? smallerWrites(frames) : frames);
    const [encoded, written] = await Promise.allSettled([closed, pipeline(source, input)]);
    if (encoded.status === 'rejected') throw encoded.reason;
    if (written.status === 'fulfilled') return;
    if (retry || !interruptedWrite(written.reason)) throw written.reason;
    // Reuse the captured frames, including duplicate stills. Never replay UI actions.
    console.warn('Tutorial input was interrupted. Retrying the same frames in smaller writes.');
  }
}
