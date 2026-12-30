import { digest } from '../procedureMediaStudio/attachments';
import { UiFailure } from '../interfaceLanguage/issue';
import type {
  ProcedureContent,
  ProcedureResponse,
  ProcedureSummary,
  SopMedia,
  SopLink,
} from '../generated/types.gen';
import { canonicalUuid, record } from '../../lib/remoteProtocol';
import { verifyLibrary } from '../procedureManuals/indexExport';
import { matchesWord } from '../procedureManuals/wordIdentity';
import type { ArchiveStatus } from './archiveStatus';
import {
  approvedManual,
  changedManual,
  sameManual,
  type ManualReference,
  type ManualType,
} from '../procedureManuals/manual';

type Id = { id: string };
type ManualFile = { sha256: string; mime: ManualType; data: string };
export type ArchiveCommand =
  | { action: 'begin'; items: (SopLink & { languages: string[] })[] }
  | (Id & { action: 'content'; revision: string; content: ProcedureContent; held: boolean })
  | (Id & SopLink & { action: 'media'; sha256: string; mime: string; data: string })
  | (Id & SopLink & ManualFile & { action: 'manual' })
  | (Id & SopLink & { action: 'word'; language: string; data: string })
  | (Id & { action: 'choose' | 'cancel' | 'finish' });

export type ArchivePort = {
  manual?: (reference: ManualReference, verifyOnly: boolean) => Promise<ManualFile>;
  snapshot: (items: readonly SopLink[]) => Promise<string | undefined>;
  read: (source: SopLink) => Promise<ProcedureResponse>;
  media: (source: SopLink, media: SopMedia) => Promise<string>;
  word: (
    source: SopLink,
    held: boolean,
    language: string,
  ) => Promise<SopLink & { data: string; language?: string | null }>;
  execute: (request: ArchiveCommand) => Promise<unknown>;
};

function checkFile(item: ProcedureSummary, copy: ProcedureResponse) {
  const { content, selected, current } = copy;
  if (copy.source_review_required)
    throw new UiFailure('Access to document references changed. Prepare the ZIP again.');
  if (content.steps.some((step) => step.document_source) && !copy.source_snapshot)
    throw new UiFailure(
      'Could not verify the document references. Refresh the library and try again.',
    );
  if (
    selected.status !== 'approved' ||
    current?.status !== 'approved' ||
    selected.procedure_id !== item.procedure_id ||
    current?.procedure_id !== item.procedure_id ||
    content.procedure_id !== item.procedure_id ||
    current?.revision !== item.revision ||
    selected.revision !== item.revision ||
    [content.language, ...(content.translations ?? []).map((tr) => tr.language)]
      .sort()
      .join(',') !== [...item.languages].sort().join(',')
  ) {
    throw new UiFailure(
      '{id} changed. Refresh the library and choose its approved revision again.',
      { id: item.procedure_id },
    );
  }
  const reference = content.steps.find((step) => step.document_source?.manual)?.document_source;
  if (!reference && !copy.manual) return;
  const manual = approvedManual(copy);
  if (!reference || !manual || !sameManual(reference, manual)) throw new UiFailure(changedManual);
  return manual;
}

function source({ procedure_id, revision }: ProcedureSummary): SopLink {
  return { procedure_id, revision };
}

export function archivePositions(
  directory: readonly ProcedureSummary[],
  selected: readonly SopLink[],
): number[] {
  const required = new Map(selected.map((item) => [item.procedure_id, item.revision]));
  const positions: number[] = [];
  for (const [index, item] of directory.entries()) {
    if (required.get(item.procedure_id) !== item.revision || item.status !== 'approved') continue;
    positions.push(index);
    required.delete(item.procedure_id);
  }
  if (!positions.length || required.size || positions.length !== selected.length)
    throw new UiFailure(libraryChanged);
  return positions;
}

export const libraryChanged =
  'The library changed while it was loading. Refresh and check the selection.';
export const archiveLimit = 'Choose a smaller ZIP. The limits are 100,000 files and 64 GiB.';
const closedArchive = 'This ZIP export is no longer open. Start a new export.';

export function archiveFailure(code: string) {
  if (
    code ===
    'Choose a smaller export. One ZIP can contain up to 10,000 procedures, 100,000 files and 64 GiB.'
  )
    return new UiFailure(archiveLimit);
  if (code === 'This procedure export is no longer open. Start a new export.')
    return new UiFailure(closedArchive);
  return new UiFailure(
    'Could not finish the ZIP. Choose a new file name, check disk space or try a smaller selection.',
  );
}

export const maxArchiveProcedures = 10_000;

export async function exportProcedures(
  rows: ProcedureSummary[],
  port: ArchivePort,
  signal: AbortSignal,
  progress: (status: ArchiveStatus) => void,
  recheckAll?: () => Promise<ProcedureSummary[]>,
) {
  signal.throwIfAborted();
  if (
    !rows.length ||
    rows.length > maxArchiveProcedures ||
    rows.some((row) => row.status !== 'approved')
  )
    throw new UiFailure('Choose between one and 10,000 approved procedures.');
  // Count the index, the approved sources and their translations before
  // loading any files. The native writer also counts media and originals.
  if (rows.reduce((total, row) => total + 1 + row.languages.length, 1) > 100_000)
    throw new UiFailure(archiveLimit);
  const first = await port.execute({
    action: 'begin',
    items: rows.map((row) => ({ ...source(row), languages: row.languages })),
  });
  if (!record(first) || !canonicalUuid(first.id))
    throw new UiFailure('Could not start the ZIP. Try again.');
  const id = first.id;
  const checks: (Pick<ProcedureResponse, 'held' | 'source_snapshot'> & {
    manual?: ManualReference;
  })[] = [];
  let finished = false;
  async function append(entry: ArchiveCommand) {
    signal.throwIfAborted();
    const reply = await port.execute(entry);
    signal.throwIfAborted();
    if (!record(reply) || reply.ok !== true)
      throw new UiFailure('A file was missing. Choose the procedures again.');
  }
  try {
    for (const [index, item] of rows.entries()) {
      signal.throwIfAborted();
      const link = source(item);
      progress({
        kind: 'prepare',
        current: index + 1,
        total: rows.length,
        procedure: item.procedure_id,
      });
      const copy = await port.read(link);
      const manual = checkFile(item, copy);
      const { content, held } = copy;
      checks.push({ held, source_snapshot: copy.source_snapshot, manual });
      await append({ action: 'content', id, revision: link.revision, content, held });
      if (manual) {
        const original = await port.manual?.(manual, false);
        if (!original?.data || original.sha256 !== manual.sha256)
          throw new UiFailure(changedManual);
        await append({ action: 'manual', id, ...link, ...original });
      }
      const seen = new Set<string>();
      for (const step of content.steps) {
        for (const media of step.media ?? []) {
          if (seen.has(media.sha256)) continue;
          const data = await port.media(link, media);
          await append({
            action: 'media',
            id,
            ...link,
            sha256: media.sha256,
            mime: media.mime,
            data,
          });
          seen.add(media.sha256);
        }
      }
      for (const language of item.languages) {
        const word = await port.word(link, held, language);
        if (!matchesWord(word, link, language))
          throw new UiFailure('The Word document did not match {id}. Refresh and try again.', {
            id: link.procedure_id,
          });
        await append({ action: 'word', id, ...link, language, data: word.data });
      }
    }
    // The service computes the same ASCII rows, ordered by exact ID, in
    // one authorized read. A position change can never silently substitute
    // a different procedure or lose the held footer.
    const entries = rows.map(
      (item, i) =>
        [
          item.procedure_id,
          item.revision,
          checks[i].held ? '1' : '0',
          checks[i].source_snapshot ?? '',
          checks[i].manual?.sha256 ?? '',
        ].join('\t') + '\n',
    );
    const prepared = await digest(new Blob([entries.sort().join('')]));
    // Windows may wait minutes for a destination. Recheck the approved
    // revisions after the dialog closes, before publishing any file.
    signal.throwIfAborted();
    progress({ kind: 'choose' });
    const choice = await port.execute({ action: 'choose', id });
    if (!record(choice) || typeof choice.chosen !== 'boolean')
      throw new UiFailure('Windows did not confirm the folder. Start a new export.');
    if (!choice.chosen) {
      finished = true;
      return false;
    }
    // A single directory page can also give the author item-specific
    // corrections. Large libraries use the same final decision below
    // without serial requests that can outlast the Windows save session.
    if (rows.length <= 200)
      for (const [index, item] of rows.entries()) {
        signal.throwIfAborted();
        progress({ kind: 'verify', current: index + 1, total: rows.length });
        const current = await port.read(source(item));
        const manual = checkFile(item, current);
        if (manual || checks[index].manual) {
          if (
            !manual ||
            !sameManual(manual, checks[index].manual) ||
            (await port.manual?.(manual, true))?.sha256 !== manual.sha256
          )
            throw new UiFailure(changedManual);
        }
        if (current.held !== checks[index].held)
          throw new UiFailure('The hold for {id} changed. Prepare the ZIP again.', {
            id: item.procedure_id,
          });
        if (current.source_snapshot !== checks[index].source_snapshot)
          throw new UiFailure('Access to document references changed. Prepare the ZIP again.');
      }
    signal.throwIfAborted();
    if (recheckAll) {
      progress({ kind: 'library' });
      verifyLibrary(rows, await recheckAll());
      signal.throwIfAborted();
    }
    if (!recheckAll && rows.length > 200)
      progress({ kind: 'verify', current: rows.length, total: rows.length });
    const current = await port.snapshot(rows.map(source));
    signal.throwIfAborted();
    if (current !== prepared) throw new UiFailure(libraryChanged);
    progress({ kind: 'finish' });
    const result = await port.execute({ action: 'finish', id });
    if (!record(result) || typeof result.saved !== 'boolean')
      throw new UiFailure('Windows did not confirm the ZIP. Check the folder before trying again.');
    finished = true;
    return result.saved;
  } finally {
    if (!finished) await port.execute({ action: 'cancel', id }).catch(() => undefined);
  }
}
