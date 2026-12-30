import { UiFailure } from '../interfaceLanguage/issue';
import { sidecarCall } from '../../hooks/useSidecar';
import { lean, type LeanOwner } from '../leanClient';
import { verifyPrintedCode } from '../procedureFeedback/paper';
import { loadAttachment } from '../sopFiles';
import { controlledClient } from '../controlledClient';
import { changedManual, checkOriginal } from '../procedureManuals/manual';
import {
  archiveFailure,
  archivePositions,
  libraryChanged,
  type ArchiveCommand,
  type ArchivePort,
} from './archive';
import type { ProcedureSummary } from '../generated/types.gen';
import { collectCatalog } from './catalog';
import { appendOrder, type TeamOrder } from './order';

export type Location = {
  code: string;
  name: string;
  display?: string;
  offset: number;
  search: string;
};
export const requestLabel: Location = {
  code: 'REQUEST/SOP',
  name: 'Request an instruction',
  offset: 0,
  search: '',
};

export async function readCatalog(
  owner: LeanOwner,
  { search, complete }: { search: string; complete?: boolean },
  signal: AbortSignal,
) {
  const locations = new Map<string, Location>();
  let layout: TeamOrder | undefined;
  let governed = false;
  let sites: string[] = [];
  const rows = await collectCatalog(
    async (offset) => {
      const result = await lean.procedures(
        owner,
        { offset, search, show: 'approved', directory: true },
        signal,
      );
      governed ||= !!result.sites;
      layout = appendOrder(layout, result, offset);
      // Offer only destinations returned on every authorized directory page.
      sites =
        offset === 0 ? (result.sites ?? []) : sites.filter((site) => result.sites?.includes(site));
      for (const [code, name] of Object.entries(result.folder_codes ?? {})) {
        const previous = locations.get(code);
        if (previous && previous.name !== name)
          throw new UiFailure('Two folders have the same code. Check the printed labels.');
        if (!previous)
          locations.set(code, { code, name, offset, search, display: layout?.paths.get(name) });
      }
      return result;
    },
    signal,
    complete,
  );
  return {
    rows,
    locations,
    layout: layout as TeamOrder | undefined,
    ...(governed ? { governed: true, sites } : {}),
  };
}

export async function readLabel(
  owner: LeanOwner,
  { search, offset, code, name, display }: Location,
  signal: AbortSignal,
) {
  const result = await lean.procedures(
    owner,
    { offset, search, show: 'approved', directory: true, label_code: code },
    signal,
  );
  if (
    !result.label_grid ||
    (code !== requestLabel.code &&
      (result.folder_codes?.[code] !== name || result.directory_order?.paths[code] !== display))
  )
    throw new UiFailure('The folder changed. Refresh the list before printing its label.');
  await verifyPrintedCode(code, result.label_grid);
  signal.throwIfAborted();
  return result.label_grid;
}

async function send(owner: LeanOwner, command: ArchiveCommand) {
  if (command.action !== 'cancel' && (!owner.valid() || !owner.supervise))
    throw new UiFailure('Reopen Procedures to check your access.');
  try {
    return await sidecarCall('service.procedure.archive', {
      expected_context: owner.context,
      command,
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : String(error);
    if (code === 'library-denied') {
      owner.lost();
      throw new UiFailure('Access changed. Reopen Procedures.');
    }
    if (code === 'Native service capacity occupied')
      throw new UiFailure('Another file is opening. Try again in a moment.');
    throw archiveFailure(code);
  }
}
export function archivePort(
  owner: LeanOwner,
  signal: AbortSignal,
  selection?: { search: string; rows: readonly ProcedureSummary[] },
): ArchivePort {
  return {
    async snapshot(items) {
      signal.throwIfAborted();
      if (!owner.valid() || !owner.supervise)
        throw new UiFailure('Reopen Procedures to check your access.');
      const reply = await lean.procedures(
        owner,
        {
          directory: true,
          show: 'approved',
          search: selection?.search ?? '',
          archive_check: selection ? archivePositions(selection.rows, items) : 'all',
        },
        signal,
      );
      signal.throwIfAborted();
      if (
        !owner.valid() ||
        !owner.supervise ||
        !Array.isArray(reply.items) ||
        reply.items.length ||
        reply.next_offset !== null ||
        !reply.archive_snapshot
      )
        throw new UiFailure(libraryChanged);
      return reply.archive_snapshot;
    },
    async manual(reference, verifyOnly) {
      if (!owner.documents || !owner.superviseDocuments || !owner.supervise || !owner.valid())
        throw Error(changedManual);
      const client = controlledClient('documents', owner.context, owner.lost);
      const { code, revision, sha256 } = reference;
      const detail = await client.read({ code, revision, for_export: true }, signal);
      const mime = checkOriginal(reference, detail);
      signal.throwIfAborted();
      if (!owner.valid()) throw Error(changedManual);
      const data = verifyOnly ? '' : (await client.original(detail, signal)).encoded;
      if (!owner.valid()) throw Error(changedManual);
      return { mime, sha256, data };
    },
    execute: (command) => send(owner, command),
    read: (source) => lean.procedure(owner, { ...source, check_library_holds: true }, signal),
    media: async (source, media) =>
      (await loadAttachment(owner, { ...source, media }, signal)).encoded,
    word: (source, held, language) =>
      lean.sopWord(
        owner,
        {
          ...source,
          language,
          check_library_holds: true,
          expected_current: source.revision,
          held,
          job: null,
          operation: null,
          serial: null,
        },
        signal,
      ),
  };
}
