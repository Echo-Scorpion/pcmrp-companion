import { sameContext } from '../lib/remoteProtocol';
import { openEngineeringBom, saveEngineeringBomDraft } from './client';
import type {
  EngineeringBomResponse,
  ErrorResponse,
  SaveEngineeringBom,
  ServiceContext,
} from './generated/types.gen';

export type {
  EngineeringBom,
  EngineeringBomDisplayLine as BomLine,
  EngineeringBomLine as BomLineInput,
} from './generated/types.gen';

type Authority = { context: ServiceContext; onAccessLost: () => void };
type Reply = { response?: Response; data?: EngineeringBomResponse; error?: ErrorResponse };

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;

function checked(reply: Reply, authority: Authority, parent: string, writing: boolean) {
  const status = reply.response?.status;
  const code = reply.error?.error;
  if (
    status === 401 ||
    (status === 403 && !writing) ||
    code === 'context_changed' ||
    (reply.data && !sameContext(reply.data.context, authority.context))
  ) {
    authority.onAccessLost();
    throw new Error('Your Companion session changed. Reopen the BOM editor.');
  }
  if (status === 403) throw new Error('You need permission to save Preliminary BOMs.');
  if (code === 'bom_capture_pending')
    throw new Error('Release verified. Wait for the next pc/MRP capture, then reopen the BOM.');
  if (status === 404 || status === 405)
    throw new Error('This part or the Engineering BOM service is unavailable.');
  if (code === 'invalid_bom_transition')
    throw new Error('A retired part or BOM must be recalled before editing.');
  if (code === 'recursive_bom')
    throw new Error('This change would make an assembly contain itself. Check the component path.');
  if (code === 'invalid_bom_component' && status === 409)
    throw new Error(
      'A new component changed. Review its ECN, then select the current part and confirm its usage.',
    );
  if (code === 'invalid_bom_component')
    throw new Error('A BOM component is unavailable. Check the part numbers and try again.');
  if (code === 'bom_unit_confirmation')
    throw new Error(
      'A replacement stock unit changed. Review the original and replacement units and confirm the quantity again.',
    );
  if (status === 409) throw new Error('The BOM changed. Reopen it to review the latest revision.');
  if (status === 400 || status === 422)
    throw new Error('Check the component numbers, quantities and effective dates.');
  if (
    status !== 200 ||
    reply.data?.contract !== 'companion-v1' ||
    reply.data.bom.parent_part_number !== parent.trim().toUpperCase()
  )
    throw new Error(
      writing
        ? 'The save could not be confirmed. Retry the same draft.'
        : 'Could not open this BOM. Try again.',
    );
  return reply.data.bom;
}

export async function openBom(authority: Authority, parent: string, signal: AbortSignal) {
  const reply = await openEngineeringBom({ headers, body: { parent_part_number: parent }, signal });
  signal.throwIfAborted();
  return checked(reply, authority, parent, false);
}

export async function saveBomDraft(
  authority: Authority,
  fields: Omit<SaveEngineeringBom, 'expected_context'>,
  signal: AbortSignal,
) {
  const body = { ...fields, expected_context: authority.context };
  // A revision can only be saved once per parent. Retrying the same authenticated
  // edit, including after reopening the window, must reuse its command receipt.
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  if (bytes.length > 256 * 1024)
    throw new Error('This BOM exceeds the shared service’s 256 KiB save limit.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).subarray(0, 16);
  digest[6] = (digest[6] & 0x0f) | 0x80;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  const commandId = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
  signal.throwIfAborted();
  const reply = await saveEngineeringBomDraft({
    headers: { ...headers, 'X-PCMRP-Command-Id': commandId },
    body,
    signal,
  });
  signal.throwIfAborted();
  const bom = checked(reply, authority, fields.parent_part_number, true);
  if (
    bom.draft?.revision !== (fields.declined_through ?? fields.expected_revision) + 1 ||
    bom.draft.source_fingerprint !== fields.source_fingerprint ||
    bom.draft.actor_sid !== authority.context.actor_sid
  )
    throw new Error(
      'The service could not confirm the saved Preliminary revision. Reopen the BOM.',
    );
  return bom;
}
