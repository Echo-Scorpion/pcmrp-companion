import { controlledClient, verifyOutput } from '../controlledClient';
import { download } from '../controlledDownload';
import type { SopApprovalPdfs, SopDocumentSource } from '../generated/types.gen';
import { matchesSource } from '../instructionSourceTools';
import { UiFailure } from '../interfaceLanguage/issue';
import type { LeanOwner } from '../leanClient';
import { approval, sameListing } from './client';

export type OriginalSelection = {
  record: SopApprovalPdfs;
  step: number;
  source: SopDocumentSource;
};

function permitted(owner: LeanOwner, selection: OriginalSelection, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!owner.documents || !owner.supervise || !owner.procedures || !owner.valid())
    throw new UiFailure('Check access to Documents.');
  const { record, step, source } = selection;
  const pinned = record.attachments?.find((row) => row.step === step)?.document_source;
  if (
    !pinned ||
    pinned.sha256 !== source.sha256 ||
    pinned.code !== source.code ||
    pinned.revision !== source.revision ||
    pinned.page !== source.page ||
    pinned.manual !== source.manual
  )
    throw new UiFailure('The original does not match the saved reference.');
}

async function stillApproved(owner: LeanOwner, selection: OriginalSelection, signal: AbortSignal) {
  const { procedure_id, revision } = selection.record;
  const fresh = await approval(owner, { procedure_id, revision }, signal);
  sameListing(selection.record, fresh);
  permitted(owner, { ...selection, record: fresh }, signal);
}

const changed = () => {
  throw new UiFailure('This approval changed. Refresh the record to check its status.');
};

export async function originalPreview(
  owner: LeanOwner,
  selection: OriginalSelection,
  signal: AbortSignal,
) {
  permitted(owner, selection, signal);
  const { source } = selection;
  const client = controlledClient('documents', owner.context, owner.lost);
  const detail = await client.read({ code: source.code, revision: source.revision }, signal);
  if (!matchesSource(source, detail))
    throw new UiFailure('The original does not match the saved reference.');
  permitted(owner, selection, signal);
  const original = await client.original(detail, signal);
  await verifyOutput(client, detail, signal, changed);
  await stillApproved(owner, selection, signal);
  return { original, detail };
}

// Recheck both independent grants and whether the original has been superseded or withdrawn
// during a long preview. Never pull a fresh file under an earlier file's name.
export async function saveOriginal(
  owner: LeanOwner,
  selection: OriginalSelection,
  opened: Awaited<ReturnType<typeof originalPreview>>,
  signal: AbortSignal,
) {
  permitted(owner, selection, signal);
  const { original, detail } = opened;
  if (!matchesSource(selection.source, detail) || original.file.sha256 !== selection.source.sha256)
    throw new UiFailure('The original does not match the saved reference.');
  const client = controlledClient('documents', owner.context, owner.lost);
  await verifyOutput(client, detail, signal, changed);
  await stillApproved(owner, selection, signal);
  download(original, detail);
}
