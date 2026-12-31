import { sameContext } from '../lib/remoteProtocol';
import { changeEngineeringWorkspace, readEngineeringWorkspace } from './client';
import { waitForBomRelease } from './bomReleaseConfirmation';
import type {
  DeliverCopy,
  ErrorResponse,
  ReviewQueueEntry,
  SavedCopy,
  ServiceContext,
  WorkspaceCommand,
  WorkspaceQuery,
  WorkspaceReadResponse,
} from './generated/types.gen';

type Authority = { context: ServiceContext; onAccessLost: () => void };
type Query = WorkspaceQuery['query'];
type Command = WorkspaceCommand['command'];
const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
export class BatchApprovalRejected extends Error {}
export class WorkspaceAccessChanged extends Error {}
export class BomNumberInUse extends Error {}

function checked<T extends { contract: string; context: ServiceContext }>(
  authority: Authority,
  reply: { response?: Response; data?: T; error?: ErrorResponse },
  writing: boolean,
  record: 'BOM' | 'part' | 'assembly copy' = 'BOM',
): T {
  const status = reply.response?.status;
  const code = reply.error?.error;
  if (
    status === 401 ||
    (!writing && status === 403) ||
    code === 'context_changed' ||
    (reply.data && !sameContext(reply.data.context, authority.context))
  ) {
    authority.onAccessLost();
    throw new WorkspaceAccessChanged('Reconnect to the shared service.');
  }
  if (status === 403) throw new Error('Your account does not have permission for this change.');
  if (code === 'bom_number_exists')
    throw new BomNumberInUse('That part number is already in use. Enter a different number.');
  if (code === 'bom_number_offer_unavailable')
    throw new Error(
      'No current reservation is available for this request. Enter a number manually or check the approved policy again.',
    );
  if (code === 'bom_analysis_limit' && record === 'BOM')
    throw new Error(
      'This review exceeds the service limits. Select a smaller assembly or reduce the build quantity.',
    );
  if (record === 'assembly copy') {
    if (code === 'bom_release_unavailable')
      throw new Error(
        'Practice delivery is unavailable for this copy. Check the current destination.',
      );
    if (code === 'bom_in_use')
      throw new Error(
        'Another submitted or approved copy already covers this serial. Check Saved copies.',
      );
    if (code === 'bom_analysis_limit')
      throw new Error(
        'This copy is too large. Try fewer edited branches or a smaller source. Limits are 20,000 occurrences, 128 levels and 16 MiB of copy data.',
      );
    if (code === 'invalid_bom_component' && !writing)
      throw new Error('Choose a captured assembly with an existing BOM.');
    if (code === 'bom_native_group_ambiguous')
      throw new Error('Resolve the duplicate pc/MRP routing headers before copying this assembly.');
    if (code === 'bom_native_export_unsupported')
      throw new Error('Check the retained BOM and the pc/MRP character set before continuing.');
  }
  if (code === 'ecn_correction_open')
    throw new Error('Resolve each open correction on the submitted ECN before approval.');
  if (code === 'ecn_correction_changed')
    throw new Error(
      'This correction or submission changed. Refresh the ECN before recording a decision.',
    );
  if (code === 'invalid_ecn_correction')
    throw new Error('Select a different field or occurrence for each correction.');
  if (code === 'part_review_changed')
    throw new Error(
      'The matching parts or affected quantities changed. Refresh the comparison on the Preliminary before continuing.',
    );
  if (code === 'part_review_required')
    throw new Error(
      'Explain why this part is distinct and resolve affected quantities on the Preliminary before continuing.',
    );
  if (record === 'part' && code === 'invalid_design_identity')
    throw new Error(
      'Check the part number, description, stock unit, location and selected part type.',
    );
  if (record === 'part' && code === 'bom_capture_pending')
    throw new Error(
      'A prior release is awaiting a fresh pc/MRP capture. Refresh after the source check.',
    );
  if (record === 'part' && code === 'bom_release_unavailable')
    throw new Error(
      'Release is unavailable for this part. Refresh the queue to check the destination.',
    );
  if (code === 'invalid_design_identity')
    throw new Error(
      'Use a part number of up to 31 characters and a description of up to 90 characters in the pc/MRP character set.',
    );
  if (code === 'bom_native_group_ambiguous')
    throw new DirectReleaseError(
      'stale',
      'The remaining pc/MRP BOM rows have different descriptions. Resolve which group the new component belongs to before approval.',
    );
  if (code === 'bom_invalid_item_numbers')
    throw new DirectReleaseError(
      'invalid',
      'Review the item numbers in the BOM editor. Use whole numbers from 0 to 9999 in display order. Renumber items can assign them for you.',
    );
  if (code === 'bom_native_export_unsupported')
    throw new DirectReleaseError(
      'invalid',
      'pc/MRP cannot store this saved BOM in its current form.',
    );
  if (code === 'bom_readback_pending')
    throw new Error('Awaiting a fresh pc/MRP capture after approval.');
  if (code === 'bom_warnings_unconfirmed')
    throw new Error('Review the proposal warnings before applying it.');
  if (code === 'bom_disposition_required')
    throw new Error('Explain why the remaining occurrences should keep the current component.');
  if (code === 'bom_repeat_unconfirmed')
    throw new Error(
      'Preview this worksheet again. Choose whether to skip or append each matching row.',
    );
  if (code === 'bom_in_use')
    throw new Error('This part is still used by a BOM. Open Where Used to see its parents.');
  if (code === 'ecn_decline_review')
    throw new Error(
      'An earlier revision was declined. Reopen this BOM or ECN and review the decision before continuing.',
    );
  if (code === 'invalid_bom_transition')
    throw new Error('The current status or effective scope does not allow this change.');
  if (code === 'bom_unit_confirmation')
    throw new Error('Confirm the saved and current stock units and check the usage per parent.');
  if (code === 'recursive_bom')
    throw new Error('These components would create a circular assembly.');
  if (code === 'invalid_bom_component')
    throw new Error(
      'Check the component numbers, quantities and dates. Reload the BOM to see if a component needs approval or a fresh pc/MRP capture.',
    );
  if (status === 409)
    throw new Error(`The ${record} changed. Reopen it and review the current revision.`);
  if (status !== 200 || !reply.data || reply.data.contract !== 'companion-v1') {
    throw new Error('The Engineering service could not confirm this request.');
  }
  return reply.data;
}

export class BomCatalogUnavailable extends Error {}

export async function readBomWorkspace<Q extends Query>(
  authority: Authority,
  query: Q,
  signal: AbortSignal,
) {
  const reply = await readEngineeringWorkspace({ headers, body: { query }, signal });
  signal.throwIfAborted();
  if (
    (query.action === 'build_date' || query.action === 'component_blockers') &&
    reply.response?.status === 400 &&
    reply.error?.error === 'invalid'
  )
    throw new Error(
      'This service does not support this check. Review the saved BOMs individually.',
    );
  if (
    (query.action === 'discover' ||
      query.action === 'review_queue' ||
      query.action === 'ecn_queue') &&
    reply.response?.status === 400 &&
    reply.error?.error === 'invalid'
  )
    throw new BomCatalogUnavailable('This shared service does not support the new BOM catalog.');
  const result = checked(
    authority,
    reply,
    query.action === 'release_file',
    query.action === 'part_detail' || query.action === 'part_review'
      ? 'part'
      : query.action.startsWith('copy_') || query.action === 'assembly_copies'
        ? 'assembly copy'
        : 'BOM',
  ).result;
  if (result.action !== query.action)
    throw new Error('The Engineering service returned a different view.');
  return result as Extract<WorkspaceReadResponse['result'], { action: Q['action'] }>;
}

// Keep uncertain writes replayable while allowing a later, intentional repeat after confirmation.
const pendingCommands = new Map<string, string>();

function savedIdentity(key: string) {
  try {
    return pendingCommands.get(key) ?? sessionStorage.getItem(key) ?? undefined;
  } catch {
    return pendingCommands.get(key);
  }
}

function rememberIdentity(key: string, value?: string) {
  if (value) pendingCommands.set(key, value);
  else pendingCommands.delete(key);
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    /* Memory retains the in-flight operation. */
  }
}

// A practice request is never resent automatically. A deliberate retry of an
// unrecorded request must use the identical intent and command ID.
function copySendKey({ context }: Authority, submission: string, attempt: number) {
  return [
    'companion',
    'copy-send',
    context.instance_id,
    context.actor_sid,
    submission,
    attempt,
  ].join(':');
}

function copyBinding(command: DeliverCopy) {
  return [
    command.target_id,
    command.proposal_id,
    command.expected_revision,
    command.content_hash,
  ].join(':');
}

export function pendingPracticeRequest(authority: Authority, command: DeliverCopy) {
  if (command.action !== 'release_copy') return;
  const key = copySendKey(authority, command.submission_id, command.expected_attempt);
  if (savedIdentity(key + ':binding') === copyBinding(command)) return savedIdentity(key);
}

export function awaitingCopyResult(authority: Authority, copy: SavedCopy) {
  return (
    !!copy.submission_id &&
    !!savedIdentity(copySendKey(authority, copy.submission_id, copy.delivery?.attempt ?? 0))
  );
}

export class DirectReleaseError extends Error {
  readonly kind: 'invalid' | 'stale' | 'unavailable';
  constructor(kind: DirectReleaseError['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

export async function changeBomWorkspace(
  authority: Authority,
  command: Command,
  signal: AbortSignal,
  suppliedId?: string,
  confirmation?: { entry: ReviewQueueEntry; onChecking: () => void },
) {
  if (confirmation) {
    const { entry } = confirmation;
    if (
      command.action !== 'release' ||
      entry.parent_part_number !== command.parent_part_number ||
      entry.source_revision !== command.source_revision ||
      entry.revision !== command.expected_revision ||
      entry.source_fingerprint !== command.source_fingerprint ||
      entry.effective_date !== command.effective_date ||
      entry.serial_scope !== command.serial_scope ||
      entry.submission_id !== command.submission_id
    )
      throw new Error('The selected proposal changed.');
  }
  const body = { expected_context: authority.context, command };
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  if (bytes.byteLength > 256 * 1024 && command.action === 'save_copy')
    throw new Error(
      'This copy exceeds the 256 KiB request limit. Reduce the number or length of edits before saving.',
    );
  if (bytes.byteLength > 256 * 1024)
    throw new Error('Split this change into smaller proposals to meet the 256 KiB request limit.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const identity =
    command.action === 'release_copy'
      ? copySendKey(authority, command.submission_id, command.expected_attempt)
      : 'companion:engineering-command:' +
        Array.from(digest, (v) => v.toString(16).padStart(2, '0')).join('');
  signal.throwIfAborted();
  const existing = savedIdentity(identity);
  if (command.action === 'release_copy') {
    if (existing || suppliedId) {
      if (!suppliedId || suppliedId !== pendingPracticeRequest(authority, command))
        throw new Error('Waiting for the previous practice result. Refresh this copy.');
    } else rememberIdentity(identity + ':binding', copyBinding(command));
  }
  const commandId = suppliedId ?? existing ?? crypto.randomUUID();
  rememberIdentity(identity, commandId);
  const reply = await changeEngineeringWorkspace({
    headers: { ...headers, 'X-PCMRP-Command-Id': commandId },
    body,
    signal,
  }).catch((error: unknown) => {
    if (!confirmation || command.action !== 'release' || signal.aborted) throw error;
    return undefined;
  });
  signal.throwIfAborted();
  const operationKey = identity + ':operation';
  if (command.action === 'release' && reply?.response?.ok) {
    const receipt = checked(authority, reply, true).result;
    const previousOperation = savedIdentity(operationKey);
    if (
      receipt.action !== 'release' ||
      receipt.parents.length !== 1 ||
      receipt.parents[0] !== command.parent_part_number ||
      receipt.revision !== command.expected_revision ||
      !receipt.operation_id ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        receipt.operation_id,
      ) ||
      (previousOperation && previousOperation !== receipt.operation_id)
    ) {
      throw new Error('The service returned a different release operation or revision.');
    }
    rememberIdentity(operationKey, receipt.operation_id);
  }
  if (
    command.action === 'release' &&
    confirmation &&
    (!reply?.response || reply.response.status >= 500 || reply.data?.result.status === 'queued')
  ) {
    const { entry } = confirmation;
    confirmation.onChecking();
    const result = await waitForBomRelease(
      entry,
      (readSignal, offset) =>
        readBomWorkspace(
          authority,
          {
            action: 'history',
            parent_part_number: entry.parent_part_number,
            source_revision: entry.source_revision,
            all_revisions: false,
            offset,
            limit: 100,
          },
          readSignal,
        ).catch((error: unknown) => {
          if (readSignal.aborted || error instanceof WorkspaceAccessChanged) throw error;
          return undefined;
        }),
      signal,
      savedIdentity(operationKey),
    );
    signal.throwIfAborted();
    if (result) {
      if (result.status === 'verified') {
        rememberIdentity(identity);
        rememberIdentity(operationKey);
      } else rememberIdentity(operationKey, result.operationId);
      return {
        action: 'release',
        parents: [entry.parent_part_number],
        revision: entry.revision,
        operation_id: result.operationId,
        status: result.status,
        warnings: [],
      };
    }
  }
  if (!reply) throw new Error('The Engineering service could not confirm this request.');
  if (
    reply.response &&
    reply.response.status < 500 &&
    (command.action !== 'release_copy' ||
      (reply.error && [400, 401, 403, 409, 422].includes(reply.response.status))) &&
    ((command.action !== 'release' && command.action !== 'release_part') ||
      reply.data?.result.status === 'verified' ||
      reply.response.status >= 400)
  ) {
    rememberIdentity(identity);
    if (command.action === 'release_copy') rememberIdentity(identity + ':binding');
    if (command.action === 'release') rememberIdentity(operationKey);
  }
  if (
    command.action === 'link_instruction' &&
    command.procedure &&
    reply.error?.error === 'sop_link'
  )
    throw new Error(
      'This SOP is unavailable, has a newer approval or does not match the part and operation. Choose the current approval and retry.',
    );
  if (command.action === 'release' && reply.error?.error === 'bom_release_unavailable')
    throw new DirectReleaseError(
      'unavailable',
      'Direct release is unavailable on this service. Reopen this BOM after a destination is configured.',
    );
  if (
    command.action === 'release' &&
    (reply.error?.error === 'stale_bom' ||
      reply.error?.error === 'invalid_bom_transition' ||
      reply.error?.error === 'changed_command')
  )
    throw new DirectReleaseError(
      'stale',
      'The pc/MRP source or approval changed. Reopen this BOM and review the current revision.',
    );
  if (
    command.action === 'release' &&
    reply.response?.status === 403 &&
    reply.error?.error !== 'context_changed'
  )
    throw new DirectReleaseError(
      'unavailable',
      'Your account does not have permission to release this BOM.',
    );
  if (
    command.action === 'approve_ecns' &&
    reply.response &&
    [400, 409, 413, 422].includes(reply.response.status) &&
    reply.error?.error !== 'context_changed' &&
    reply.error?.error !== 'changed_command'
  )
    throw new BatchApprovalRejected(
      'No ECNs were approved by this request. A proposal changed or is ineligible. Review the refreshed queue.',
    );
  const result = checked(
    authority,
    reply,
    true,
    command.action.endsWith('_part')
      ? 'part'
      : command.action.endsWith('_copy')
        ? 'assembly copy'
        : 'BOM',
  ).result;
  if (result.action !== command.action)
    throw new Error('The Engineering service returned a different command.');
  return result;
}
