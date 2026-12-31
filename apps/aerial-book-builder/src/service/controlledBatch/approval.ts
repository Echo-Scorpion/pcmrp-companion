import { ControlledProblem, messageFor, type ControlledClient } from '../controlledClient';
import { sameContext } from '../../lib/remoteProtocol';
import type { LibraryDetail, Organization } from '../controlledLibrary';
import { cleanScope } from '../controlledModel';
import { publication } from './draft';
import { typeForApproval } from '../documentFiling/filing';
import type { DocumentType } from '../generated/types.gen';
import {
  confirmRow,
  editRow,
  fileConflict,
  historyProblem,
  reviewProblem,
  selected,
  type History,
  type Row,
} from './queue';

type Update = (row: Row) => void;
const changed = 'The revision history changed. Check the files again before continuing.';

// Walk exact-number history, including superseded and withdrawn originals.
// A partial or mixed list cannot establish that a label or file is new.
async function inspect(client: ControlledClient, row: Row, signal: AbortSignal): Promise<Row> {
  const { code } = publication(row.draft);
  const history: History = { labels: [] };
  let offset: number | null = 0;
  let snapshot: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await client.list(
      { view: 'history', code, offset, include_summary: true },
      signal,
    );
    signal.throwIfAborted();
    if (offset && snapshot !== page.summary?.snapshot) throw new ControlledProblem(changed);
    snapshot = page.summary?.snapshot;
    for (const item of page.items) {
      history.latest ??= item;
      const latest = history.latest.publication;
      const p = item.publication;
      const file = item.card?.file;
      if (
        !file ||
        !/^[a-f0-9]{64}$/.test(file.sha256) ||
        p.code !== code ||
        p.kind !== latest.kind ||
        p.latest_revision !== latest.revision ||
        p.revision !== String(Number(latest.revision) - history.labels.length) ||
        p.status !==
          (p.withdrawn ? 'withdrawn' : p.revision === latest.revision ? 'current' : 'superseded')
      )
        throw new ControlledProblem(changed);
      history.labels.push(p.label);
      if (file.sha256 === row.intake?.file.sha256) history.matching ??= item;
    }
    offset = page.next_offset;
    if (offset === null && page.summary && page.summary.total !== history.labels.length)
      throw new ControlledProblem(changed);
  } while (offset !== null);
  if (history.latest && String(history.labels.length) !== history.latest.publication.revision)
    throw new ControlledProblem(changed);
  const latest = history.latest?.publication;
  const replacing =
    latest?.status === 'current' && latest.revision === row.replacing && !history.matching
      ? row.replacing
      : undefined;
  const result = { ...row, history, replacing, error: undefined, selected: !history.matching };
  if (
    historyProblem(result) ||
    (row.approval && row.approval.expected_revision !== (latest?.revision ?? '0'))
  )
    result.approval = undefined;
  return result;
}

export async function prepareRevision(
  client: ControlledClient,
  row: Row,
  signal: AbortSignal,
  types: DocumentType[] = [],
): Promise<Row> {
  const prior = row.history?.latest?.publication;
  if (!selected(row) || !prior || prior.status !== 'current' || row.history?.matching)
    throw new ControlledProblem(changed);
  signal.throwIfAborted();
  const { publication: current, definition } = await client.read(
    { code: prior.code, revision: prior.revision },
    signal,
  );
  signal.throwIfAborted();
  if (
    current.kind === 'form' ||
    current.status !== 'current' ||
    current.kind !== prior.kind ||
    definition.file?.sha256 !== row.history?.latest?.card?.file?.sha256
  )
    throw new ControlledProblem(changed);
  const organization = definition.organization;
  const inheritSource =
    definition.source &&
    row.draft.source === 'Engineering' &&
    !row.draft.reference &&
    !row.draft.sourceVersion;
  const choice = types.find((item) => item.id === (current.document_type?.id ?? current.kind));
  const next = editRow(row, {
    kind: current.kind,
    documentType: choice ? typeForApproval(choice) : (current.document_type ?? undefined),
    scope: cleanScope(current.scope),
    ...(inheritSource && {
      source: definition.source!,
      reference: definition.reference ?? '',
      sourceVersion: '',
    }),
    instructions: row.draft.instructions || definition.instructions,
    folder: row.draft.folder || organization?.folder || '',
    tags: row.draft.tags || organization?.tags?.join(', ') || '',
    reviewOn: row.draft.reviewOn || organization?.review_on || '',
  });
  return { ...next, replacing: current.revision, beforeRevision: row.beforeRevision ?? row.draft };
}

async function scan(client: ControlledClient, rows: Row[], signal: AbortSignal, update: Update) {
  if (
    client.system !== 'documents' ||
    rows.length > 8 ||
    rows.some((row) => row.pending || (row.receipt && !row.verified))
  )
    throw new ControlledProblem('Resolve the outstanding approval before continuing.');
  const files = rows.filter(selected);
  for (const row of files) {
    const conflict = fileConflict(row, rows);
    if (conflict) throw new ControlledProblem(conflict);
  }
  const checked: Row[] = [];
  for (const row of files) {
    const next = await inspect(client, row, signal);
    signal.throwIfAborted();
    checked.push(next);
    update(next);
  }
  return checked;
}

export async function checkFiles(
  client: ControlledClient,
  rows: Row[],
  signal: AbortSignal,
  update: Update,
  progress?: (row: Row, percent: number) => void,
) {
  const checked = await scan(client, rows, signal, update);
  for (const row of checked) {
    if (row.upload || !row.intake || historyProblem(row)) continue;
    signal.throwIfAborted();
    try {
      progress?.(row, 0);
      const upload = await client.stageFile(row.intake, signal, (percent) => {
        if (!signal.aborted) progress?.(row, percent);
      });
      signal.throwIfAborted();
      update({ ...row, upload, seen: undefined });
    } catch (problem) {
      signal.throwIfAborted();
      update({ ...row, error: messageFor(problem) });
      if (!(problem instanceof ControlledProblem) || problem.code !== 'invalid_original')
        throw problem;
    }
  }
}

function organizationKey(org?: Organization | null) {
  return JSON.stringify([
    org?.folder ?? null,
    org?.tags ?? [],
    org?.review_on ?? null,
    org?.document_type?.id,
    org?.document_type?.name,
    org?.document_type?.kind,
  ]);
}

function matches(row: Row, detail: LibraryDetail) {
  const entry = row.approval!;
  const { publication: p, definition: d } = detail;
  const file = row.intake!.file;
  return (
    p.code === entry.code &&
    p.label === entry.label &&
    p.kind === entry.kind &&
    p.title === entry.title &&
    p.reason === entry.reason &&
    p.approved.sid === row.owner?.actor_sid &&
    Number.isFinite(Date.parse(p.approved.at)) &&
    JSON.stringify(cleanScope(p.scope)) === JSON.stringify(entry.scope) &&
    d.file?.sha256 === file.sha256 &&
    d.file.media_type === file.media_type &&
    d.file.byte_length === file.byte_length &&
    d.pages === row.seen?.total &&
    d.instructions === entry.instructions &&
    d.source === entry.source &&
    (d.reference ?? null) === entry.reference &&
    (d.source_version ?? null) === entry.source_version &&
    organizationKey(d.organization) === organizationKey(entry.organization)
  );
}

// A lost response keeps the exact command frozen. Once a receipt exists a
// retry can only read that revision, even if verification is interrupted.
export async function recover(
  client: ControlledClient,
  row: Row,
  signal: AbortSignal,
  update: Update,
) {
  if (
    client.system !== 'documents' ||
    !row.owner ||
    !sameContext(client.context, row.owner) ||
    !row.approval ||
    row.verified ||
    (!row.receipt && !row.pending)
  )
    throw new ControlledProblem('Return to the original approval to check its result.');
  signal.throwIfAborted();
  let saved = row;
  if (!row.receipt) {
    try {
      const receipt = await client.approveFile(row.approval, signal);
      saved = { ...row, pending: false, receipt, selected: false, error: undefined };
      update(saved);
    } catch (problem) {
      signal.throwIfAborted();
      const code = problem instanceof ControlledProblem && problem.code;
      if (
        code &&
        [
          'stale_publication',
          'duplicate_label',
          'upload_changed',
          'invalid_original',
          'scope_mismatch',
          'source_mismatch',
          'invalid',
        ].includes(code)
      ) {
        update({
          ...row,
          pending: false,
          approval: undefined,
          owner: undefined,
          history: undefined,
          replacing: undefined,
          error: messageFor(problem),
          ...((code === 'upload_changed' || code === 'invalid_original') && {
            upload: undefined,
            seen: undefined,
          }),
        });
      }
      throw problem;
    }
  }
  signal.throwIfAborted();
  const { code, revision } = saved.receipt!;
  const verified = await client.read({ code, revision }, signal);
  signal.throwIfAborted();
  if (!matches(saved, verified))
    throw new ControlledProblem(
      'The saved record does not match the reviewed file. Check the revision in the library.',
    );
  update({ ...saved, verified });
}

export async function approveFiles(
  client: ControlledClient,
  rows: Row[],
  editBom: boolean,
  signal: AbortSignal,
  update: Update,
) {
  const checked = await scan(client, rows, signal, update);
  for (const row of checked) {
    if (
      !row.approval ||
      reviewProblem(row, editBom) ||
      JSON.stringify(confirmRow(row, editBom).approval) !== JSON.stringify(row.approval)
    )
      throw new ControlledProblem(changed);
  }
  for (const row of checked) {
    signal.throwIfAborted();
    // A withdrawal leaves the same revision counter. Check its status
    // immediately before sending, even if other approvals have taken time.
    if (row.replacing && checked.length > 1) {
      const latest = await inspect(client, row, signal);
      signal.throwIfAborted();
      if (!latest.approval || latest.replacing !== row.replacing) {
        update(latest);
        throw new ControlledProblem(changed);
      }
    }
    const pending = { ...row, pending: true, owner: client.context };
    update(pending);
    await recover(client, pending, signal, update);
  }
}
