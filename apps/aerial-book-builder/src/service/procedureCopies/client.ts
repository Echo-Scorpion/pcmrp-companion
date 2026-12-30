import type { UiKey } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { sidecarCall } from '../../hooks/useSidecar';
import { sopCopies, sopIssue, sopPlacement } from '../generated/sdk.gen';
import type {
  SopCopies,
  SopCopiesQuery,
  SopCopyItem,
  SopIssue,
  SopPlacement,
} from '../generated/types.gen';
import { leanRead, leanWrite, type LeanOwner } from '../leanClient';
import { digest } from '../sopFiles';
import { downloadPdf } from './download';
import { copyState } from './model';

export const register = leanRead<SopCopiesQuery, SopCopies>(sopCopies);
export const issue = leanWrite<SopIssue>(
  'sop-issue',
  sopIssue,
  (result, body) =>
    result.reference === body.copy_id && result.outcome === 'sop_issued' && result.revision === '1',
);
export const place = leanWrite<SopPlacement>(
  'sop-placement',
  sopPlacement,
  (result, body) =>
    result.reference === body.copy_id &&
    result.outcome === 'sop_' + body.action &&
    result.revision === String(Number(body.expected_version) + 1),
);

function allowed(owner: LeanOwner, signal: AbortSignal) {
  signal.throwIfAborted();
  if (owner.procedures && owner.supervise && owner.valid()) return;
  owner.lost();
  throw new UiFailure('Reopen Procedures to check your access.');
}

export async function render(owner: LeanOwner, signal: AbortSignal) {
  allowed(owner, signal);
  const response = await sidecarCall<{ data: string }>('service.procedure.render-pdf', {
    expected_context: owner.context,
  }).catch(() => {
    throw new UiFailure(
      'Could not prepare a station PDF. Use the updated desktop app and keep the preview open. Check the size of any photos.',
    );
  });
  allowed(owner, signal);
  const { data } = response;
  if (!data || data.length > 4 * Math.ceil((8 * 1024 * 1024) / 3) || !data.startsWith('JVBERi'))
    throw new UiFailure('Could not prepare a PDF under 8 MB. Check the size of your photos.');
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const file = new Blob([bytes], { type: 'application/pdf' });
  if (file.size > 8 * 1024 * 1024)
    throw new UiFailure('Reduce the photos to keep the PDF under 8 MB.');
  const sha256 = await digest(file);
  allowed(owner, signal);
  return { data, file, sha256 };
}

export function identify({ copy_id, procedure_id, revision }: SopCopyItem) {
  return { copy_id, procedure_id, revision };
}

function paperState({ version, current, status, held, replace }: SopCopyItem) {
  return { version, current, status, held, replace };
}

async function stillCurrent(owner: LeanOwner, item: SopCopyItem, signal: AbortSignal) {
  const current = await register(
    owner,
    { procedure_id: item.procedure_id, search: item.copy_id, include_withdrawn: true },
    signal,
  );
  const copy = current.items.find((row) => row.copy_id === item.copy_id);
  allowed(owner, signal);
  return (
    !!copy &&
    copy.procedure_id === item.procedure_id &&
    copy.sha256 === item.sha256 &&
    copy.revision === item.revision &&
    copy.version === item.version &&
    copy.status === item.status &&
    copy.current === item.current &&
    copy.held === item.held &&
    copy.replace === item.replace
  );
}

export async function saveOriginal(
  owner: LeanOwner,
  item: SopCopyItem,
  signal: AbortSignal,
  password?: string,
): Promise<UiKey> {
  allowed(owner, signal);
  if (!(await stillCurrent(owner, item, signal)))
    throw new UiFailure('This copy has changed. Refresh Paper copies to check its status.');
  const result = await downloadPdf(
    {
      expected_context: owner.context,
      expected_state: paperState(item),
      ...identify(item),
      sha256: item.sha256,
    },
    password,
    'The original PDF could not be saved. Refresh Paper copies, then choose a new file name.',
  );
  allowed(owner, signal);
  if (result.changed)
    throw new UiFailure(
      'Copy changed while choosing a file. Nothing was saved. Review its current status before trying again.',
    );
  if (!result.saved) return 'Save cancelled.';
  if (copyState(item).archived)
    return result.protected
      ? 'Protected copy saved. Keep it off the shop floor.'
      : 'Reference saved. Keep it off the shop floor.';
  // A hold can also arrive while Windows finishes writing the local PDF.
  const confirmed = await stillCurrent(owner, item, signal).catch(() => false);
  allowed(owner, signal);
  if (!confirmed)
    throw new UiFailure(
      'Keep the saved PDF off the station. Its status changed or could not be checked. Review Paper copies before using it.',
    );
  if (result.protected)
    return item.status === 'issued'
      ? 'Protected PDF saved. Print one copy and confirm placement.'
      : 'Protected PDF saved. Issue another copy for a different location.';
  return item.status === 'issued'
    ? 'PDF saved. Print one copy and confirm after putting it in place.'
    : 'PDF saved. Issue another copy to post it at a different location.';
}
