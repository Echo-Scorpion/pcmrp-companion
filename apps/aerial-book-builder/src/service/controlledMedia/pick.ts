import { ControlledProblem, verifyOutput, type ControlledClient } from '../controlledClient';
import type { LibraryDetail, LibraryItem } from '../controlledLibrary';
import { leanId } from '../leanValues';
import { sameControlledFile } from '../controlledModel';
import { fileTypes, type FileType } from './formats';
import { validFile } from './transfer';

export function available(row: LibraryItem, allowed: FileType[]) {
  const { publication: p, card } = row;
  return (
    p.status === 'current' &&
    !p.withdrawn &&
    p.latest_revision === p.revision &&
    !!card?.file &&
    validFile(card.file) &&
    allowed.includes(card.file.media_type)
  );
}
export async function copySelections(
  client: ControlledClient,
  rows: LibraryItem[],
  allowed: FileType[],
  signal: AbortSignal,
  progress?: (label: string) => void,
) {
  const changed = new ControlledProblem(
    'The original changed or is unavailable. Search again and check the current revision.',
  );
  const copies: File[] = [];
  const revisions: LibraryDetail[] = [];
  for (const item of rows) {
    signal.throwIfAborted();
    const { publication, card } = item;
    if (!available(item, allowed) || !card?.file) throw changed;
    const { code, revision, label } = publication;
    progress?.('Checking ' + code + '…');
    const detail = await client.read({ code, revision }, signal);
    const p = detail.publication;
    if (
      p.status !== 'current' ||
      p.withdrawn ||
      p.latest_revision !== revision ||
      p.revision !== revision ||
      p.code !== code ||
      p.label !== label ||
      !sameControlledFile(detail.definition.file, card.file)
    )
      throw changed;
    const { bytes, blob, file } = await client.original(detail, signal, (percent) =>
      progress?.(code + ' · ' + percent + '%'),
    );
    signal.throwIfAborted();
    if (!sameControlledFile(file, card.file)) throw changed;
    const copy = new File(
      [blob ?? bytes],
      code + '_Rev-' + label + '.' + fileTypes[file.media_type][0],
      { type: file.media_type },
    );
    if (copy.size !== file.byte_length) throw changed;
    revisions.push(detail);
    copies.push(copy);
  }
  // Re-read every selection after all downloads. Do not populate a partial selection.
  for (const detail of revisions) await verifyOutput(client, detail, signal, () => {});
  signal.throwIfAborted();
  return copies;
}

// The Skills preview matches local photos by exact employee ID. Never infer one
// from a document number, a title, the order in the roster or the file name.
export function portraitCopies(files: File[], ids: string[]): File[] {
  const invalid = new ControlledProblem('Choose one different employee for each photo.');
  if (!files.length || ids.length !== files.length || new Set(ids).size !== ids.length)
    throw invalid;
  return files.map((file, index) => {
    const id = ids[index];
    const type = file.type;
    if (!id || !leanId.test(id) || (type !== 'image/jpeg' && type !== 'image/png')) throw invalid;
    return new File([file], id + '.' + fileTypes[type][0], { type });
  });
}
