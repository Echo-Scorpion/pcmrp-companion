import type { SopCaptureRow, SopPhoneView } from '../service/generated/types.gen';
import { CHUNK, encode, type SopAttachment } from '../service/procedureMediaStudio/attachments';
import { PhoneProblem, type Phone } from './requests';
import { checkRows, type Problem } from '../service/procedureMediaStudio/captureBounds';

export type Take = { title: string; words: string; files: SopAttachment[] };
export function blankTake(): Take {
  return { title: '', words: '', files: [] };
}
export function validateTakes(view: SopPhoneView, takes: Take[]): Problem | null {
  for (const { files } of takes) {
    if (files.some(({ file, media }) => file.type !== media.mime || file.size !== media.size))
      return 'file';
  }
  return checkRows(
    view,
    takes.map(({ title, words, files }) => ({
      title,
      words,
      media: files.map((item) => item.media),
    })),
  );
}
type Piece = { file: Blob; sha256: string; part: number };
export type Transfer = {
  id: string;
  keys: string[];
  pieces: Piece[];
  rows: SopCaptureRow[];
  next: number;
};

// Freeze the manifest and command IDs once, retaining immutable blobs rather than a full base64 copy.
export function prepareTransfer(view: SopPhoneView, takes: Take[]): Transfer {
  if (validateTakes(view, takes)) throw new PhoneProblem('file');
  const pieces: Piece[] = [];
  const seen = new Set<string>();
  const rows = takes.map(({ title, words, files }) => ({
    ...(!view.step && { title: title.trim() }),
    ...(words.trim() && { words: words.trim() }),
    media: files.map(({ file, media }) => {
      const { sha256 } = media;
      if (!seen.has(sha256)) {
        seen.add(sha256);
        for (let part = 0; part * CHUNK < file.size; part++) pieces.push({ file, sha256, part });
      }
      return { ...media, alt: media.alt.trim() };
    }),
  }));
  if (new TextEncoder().encode(JSON.stringify(rows)).length > 250_000)
    throw new PhoneProblem('file');
  const id = 'T' + crypto.randomUUID().replaceAll('-', '').slice(0, 24).toUpperCase();
  const keys = Array.from({ length: pieces.length + 1 }, () => crypto.randomUUID());
  return { id, keys, pieces, rows, next: 0 };
}

export async function resumeTransfer(
  phone: Phone,
  plan: Transfer,
  signal: AbortSignal,
  progress: (current: number, total: number) => void,
) {
  const current = await phone.refresh(signal);
  if (current.state === 'ready' && plan.next < plan.pieces.length) throw new PhoneProblem('pair');
  while (plan.next < plan.keys.length) {
    signal.throwIfAborted();
    const index = plan.next;
    progress(index + 1, plan.keys.length);
    const command = { transfer_id: plan.id, sequence: index + 1 };
    if (index < plan.pieces.length) {
      const { file, sha256, part } = plan.pieces[index];
      const bytes = new Uint8Array(
        await file.slice(part * CHUNK, (part + 1) * CHUNK).arrayBuffer(),
      );
      signal.throwIfAborted();
      const piece = { sha256, part, size: file.size, data: encode(bytes) };
      await phone.send({ ...command, piece }, plan.keys[index], signal);
    } else {
      await phone.send({ ...command, rows: plan.rows }, plan.keys[index], signal);
    }
    plan.next++;
  }
}
