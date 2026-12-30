import { sidecarCall } from '../../hooks/useSidecar';
import type { LeanOwner } from '../leanClient';
import {
  englishBlock,
  invalidDraft,
  type Availability,
  type Capability,
  type DraftQuestion,
  type LocalModel,
} from './model';

type Owner = Pick<LeanOwner, 'context' | 'supervise' | 'procedures' | 'valid'>;
const method = 'service.procedure.translate';

async function pixels(image: Blob, signal: AbortSignal) {
  if (
    !image.size ||
    image.size > 2 * 1024 * 1024 ||
    !['image/jpeg', 'image/png'].includes(image.type)
  )
    throw Error(invalidDraft);
  const bitmap = await createImageBitmap(image);
  const canvas = document.createElement('canvas');
  try {
    signal.throwIfAborted();
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 8_000_000)
      throw Error(invalidDraft);
    // The worker never receives a path, an image container, EXIF or a cropped photo.
    const size = 512;
    canvas.width = canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) throw Error(invalidDraft);
    context.fillStyle = '#fff';
    context.fillRect(0, 0, size, size);
    const scale = Math.min(size / bitmap.width, size / bitmap.height);
    const w = bitmap.width * scale,
      h = bitmap.height * scale;
    context.drawImage(bitmap, (size - w) / 2, (size - h) / 2, w, h);
    const bytes = context.getImageData(0, 0, size, size).data;
    const rgb = new Uint8Array(size * size * 3);
    for (let i = 0, out = 0; i < bytes.length; i += 4) {
      rgb[out++] = bytes[i];
      rgb[out++] = bytes[i + 1];
      rgb[out++] = bytes[i + 2];
    }
    let data = '';
    for (let n = 0; n < rgb.length; n += 8192)
      data += String.fromCharCode(...rgb.subarray(n, n + 8192));
    return btoa(data);
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

export function writingPack(owner: Owner): LocalModel {
  const call = <T>(command: Record<string, unknown>) =>
    sidecarCall<T>(method, { expected_context: owner.context, command });
  const permitted = (cap: Capability) =>
    owner.supervise &&
    owner.valid() &&
    cap.kind !== 'translate' &&
    (cap.kind !== 'quiz' || owner.procedures) &&
    !englishBlock(cap.language);
  async function availability(cap: Capability): Promise<Availability> {
    if (!permitted(cap)) return 'unavailable';
    try {
      const answer = await call<{ available: boolean }>({
        action: 'writer_status',
        kind: cap.kind,
        language: cap.language,
      });
      return answer?.available === true && permitted(cap) ? 'available' : 'unavailable';
    } catch {
      return 'unavailable';
    }
  }
  return {
    label: 'On-device writing pack',
    availability,
    async generate(input, signal) {
      signal.throwIfAborted();
      if (input.kind === 'translate' || (await availability(input)) !== 'available')
        throw Error(invalidDraft);
      signal.throwIfAborted();
      const { kind, language } = input;
      const request =
        input.kind === 'reason'
          ? { kind, language, keyPoints: input.keyPoints, rgb: await pixels(input.image, signal) }
          : input.kind === 'quiz'
            ? { kind, language, steps: input.steps }
            : { kind, language, text: input.text };
      signal.throwIfAborted();
      if (!permitted(input)) throw Error(invalidDraft);
      const id = crypto.randomUUID();
      const cancel = () => {
        void call({ action: 'cancel', id }).catch(() => {});
      };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        const reply = await call<{
          options?: string[];
          reason?: string;
          questions?: DraftQuestion[];
        }>({ action: 'draft', id, request });
        signal.throwIfAborted();
        if (!permitted(input)) throw Error(invalidDraft);
        if (kind === 'polish' && reply?.options?.length === 3)
          return { kind, options: reply.options };
        if (kind === 'reason' && typeof reply?.reason === 'string')
          return { kind, reason: reply.reason };
        if (kind === 'quiz' && reply?.questions?.length === 5)
          return { kind, questions: reply.questions };
        throw Error(invalidDraft);
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },
  };
}
