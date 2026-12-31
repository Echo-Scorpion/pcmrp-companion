import { validTagSettings } from '../service/sharedTags/selection';
import { isContext, record, sameContext } from '../lib/remoteProtocol';
import type {
  LeanReceipt,
  ProcedureContent,
  ServiceContext,
  SopMobileRoute,
  SopMobileSave,
  SopMobileUpload,
  SopReviewers,
} from '../service/generated/types.gen';
import { leanLabel } from '../service/leanValues';
import { routingIssue } from '../service/procedureAccess/approval';
import { CHUNK, digest, encode, type SopFiles } from '../service/procedureMediaStudio/attachments';
import { contentIssue } from '../service/procedureWork';
import type { PairedSource } from './pairedSource';

type Alias = 'session' | 'draft-route' | 'draft-media' | 'save-draft' | 'edit-source';
export type Issue =
  | 'access'
  | 'invalid'
  | 'changed'
  | 'review'
  | 'media'
  | 'large'
  | 'retry'
  | 'expired'
  | 'conflict';
export class MobileIssue extends Error {
  readonly code: Issue;
  constructor(code: Issue) {
    super(code);
    this.code = code;
  }
}
const bytes = (body: string) => new TextEncoder().encode(body).length;

export async function post(
  path: Alias,
  body: string,
  signal: AbortSignal,
  send: typeof fetch,
  expected?: ServiceContext,
  id?: string,
) {
  signal.throwIfAborted();
  if (bytes(body) > 256 * 1024) throw new MobileIssue('large');
  const headers = new Headers({
    'Content-Type': 'application/json',
    'X-PCMRP-Contract': 'companion-v1',
  });
  if (id) headers.set('X-PCMRP-Command-Id', id);
  try {
    const response = await send('/capture/api/' + path, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      credentials: 'same-origin',
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'same-origin',
    });
    signal.throwIfAborted();
    if ([401, 403, 404, 410, 426].includes(response.status)) throw new MobileIssue('access');
    if (response.status === 409) {
      const reason = (await response.json())?.error;
      if (reason === 'context_changed') throw new MobileIssue('access');
      if (reason === 'sop_pair') throw new MobileIssue('expired');
      if (reason === 'stale_lean') throw new MobileIssue('conflict');
      if (['sop_media', 'sop_media_limit', 'sop_video'].includes(reason))
        throw new MobileIssue('media');
      throw new MobileIssue('changed');
    }
    if (response.status === 413) throw new MobileIssue('large');
    if ([400, 422].includes(response.status)) throw new MobileIssue('invalid');
    if (
      response.status !== 200 ||
      !response.headers.get('content-type')?.startsWith('application/json')
    )
      throw new MobileIssue('retry');
    const value: unknown = await response.json();
    signal.throwIfAborted();
    if (!record(value) || value.contract !== 'companion-v1' || !isContext(value.context))
      throw new MobileIssue('retry');
    if (expected && !sameContext(expected, value.context)) throw new MobileIssue('access');
    return { ...value, context: value.context };
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof MobileIssue ? error : new MobileIssue('retry');
  }
}

function labels(value: unknown) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && leanLabel(item));
}
function validReview(view: SopReviewers, paired: boolean) {
  const plan = view.route;
  return (
    !view.copy_preview &&
    Array.isArray(view.people) &&
    view.people.every(
      (person) =>
        record(person) &&
        typeof person.sid === 'string' &&
        !!person.sid &&
        (person.name === null || typeof person.name === 'string'),
    ) &&
    (!view.sites || labels(view.sites)) &&
    validTagSettings(view.tag_settings) &&
    (!view.restricted_tags || labels(view.restricted_tags)) &&
    (!plan ||
      (record(plan) &&
        (!plan.authors?.length || (paired && labels(plan.authors))) &&
        labels(plan.required) &&
        labels(plan.rules) &&
        labels(plan.unavailable) &&
        typeof plan.independent === 'boolean' &&
        (!plan.pools ||
          (Array.isArray(plan.pools) &&
            plan.pools.every(
              (group) => record(group) && typeof group.name === 'string' && labels(group.members),
            ))) &&
        (!plan.candidates || labels(plan.candidates))))
  );
}
export async function readReview(
  draft: ProcedureContent | undefined,
  signal: AbortSignal,
  expected?: ServiceContext,
  send: typeof fetch = fetch,
  ticket?: string,
) {
  const expected_context = (await post('session', '{}', signal, send, expected)).context;
  const query: SopMobileRoute = {
    expected_context,
    ...(draft && ticket && { ticket }),
    scope: draft
      ? {
          procedure_id: draft.procedure_id,
          folder: draft.folder || null,
          tags: draft.tags ?? [],
          signoffs: draft.signoffs ?? 1,
        }
      : undefined,
  };
  const result = (await post(
    'draft-route',
    JSON.stringify(query),
    signal,
    send,
    expected_context,
  )) as unknown as SopReviewers;
  if (!validReview(result, !!(draft && ticket))) throw new MobileIssue('invalid');
  return result;
}

type Part = { key: string; file: Blob; sha256: string; part: number };
export type Plan = {
  attempted: boolean;
  readonly view: SopReviewers;
  readonly body: string;
  readonly id: string;
  readonly pieces: Part[];
};

export async function prepareDraft(
  view: SopReviewers,
  draft: ProcedureContent,
  files: SopFiles,
  approvers: string[],
  paired?: PairedSource,
): Promise<Plan> {
  if (paired) {
    const source = paired.content;
    const fixed = [
      'procedure_id',
      'language',
      'folder',
      'tags',
      'signoffs',
      'part_number',
      'operation',
      'occurrence',
      'review_on',
      'paper',
      'requires_reverification',
    ] as const;
    const languages = (content: ProcedureContent) =>
      content.translations?.map((t) => [t.language, !!t.auto_translate_on_save]);
    if (
      fixed.some((k) => JSON.stringify(draft[k]) !== JSON.stringify(source[k])) ||
      JSON.stringify(languages(draft)) !== JSON.stringify(languages(source))
    )
      throw new MobileIssue('changed');
    if (JSON.stringify(approvers) !== JSON.stringify(paired.approvers))
      throw new MobileIssue('review');
  }
  if (contentIssue(draft)) throw new MobileIssue('invalid');
  const pool = !approvers.length && !!view.route?.pools?.length;
  if (
    (approvers.length && approvers.length !== (draft.signoffs ?? 1)) ||
    new Set(approvers).size !== approvers.length ||
    approvers.some((id) => !view.people.some((person) => person.sid === id)) ||
    (!approvers.length && !pool && view.route?.hold_unassigned) ||
    routingIssue(view.route, approvers, view.context.actor_sid)
  )
    throw new MobileIssue('review');
  const command: SopMobileSave = {
    expected_context: view.context,
    expected_revision: paired?.expected_revision ?? '0',
    expected_status: paired?.expected_status ?? null,
    ...(paired && { ticket: paired.ticket }),
    expect_no_holds: true,
    content: draft,
    approvers,
    pool_preview: pool ? view.route?.pool_preview : undefined,
  };
  const body = JSON.stringify(command);
  if (bytes(body) > 256 * 1024) throw new MobileIssue('large');
  const pieces: Part[] = [];
  const seen = new Set<string>();
  for (const media of draft.steps.flatMap((step) => step.media ?? [])) {
    const { sha256 } = media;
    const file = files[sha256];
    if (!file || file.type !== media.mime || file.size !== media.size)
      throw new MobileIssue('media');
    if (seen.has(sha256)) continue;
    if ((await digest(file)) !== sha256) throw new MobileIssue('media');
    seen.add(sha256);
    if (paired?.files[sha256]) continue;
    for (let part = 0; part * CHUNK < file.size; part++)
      pieces.push({ file, sha256, part, key: crypto.randomUUID() });
  }
  return { view, body, id: crypto.randomUUID(), attempted: false, pieces };
}

// Once the final request may have left, no preflight of the reference may
// run again. It might now belong to this exact, already accepted command.
export async function sendDraft(
  plan: Plan,
  signal: AbortSignal,
  progress: (at: number, count: number) => void,
  send: typeof fetch = fetch,
) {
  const expected_context = plan.view.context;
  const command: SopMobileSave = JSON.parse(plan.body);
  if (plan.attempted) {
    await post('session', '{}', signal, send, expected_context);
  } else {
    const current = await readReview(
      command.content,
      signal,
      expected_context,
      send,
      command.ticket ?? undefined,
    );
    if (JSON.stringify(current) !== JSON.stringify(plan.view)) throw new MobileIssue('changed');
    for (const [i, item] of plan.pieces.entries()) {
      signal.throwIfAborted();
      progress(i + 1, plan.pieces.length);
      const { file, part, sha256, key } = item;
      const raw = await file.slice(part * CHUNK, (part + 1) * CHUNK).arrayBuffer();
      const packet: SopMobileUpload = {
        expected_context,
        ...(command.ticket && { ticket: command.ticket }),
        purpose: 'instruction',
        sha256,
        part,
        size: file.size,
        data: encode(new Uint8Array(raw)),
      };
      const receipt = (await post(
        'draft-media',
        JSON.stringify(packet),
        signal,
        send,
        expected_context,
        key,
      )) as unknown as LeanReceipt;
      if (
        receipt.outcome !== 'saved' ||
        receipt.reference !== sha256 ||
        receipt.revision !== String(part + 1)
      )
        throw new MobileIssue('media');
    }
  }
  signal.throwIfAborted();
  plan.attempted = true;
  progress(0, 0);
  const result = (await post(
    'save-draft',
    plan.body,
    signal,
    send,
    expected_context,
    plan.id,
  )) as unknown as LeanReceipt;
  if (
    result.reference !== command.content.procedure_id ||
    result.revision !== String(BigInt(command.expected_revision) + 1n) ||
    result.outcome !== 'draft' ||
    result.card_results !== undefined
  )
    throw new MobileIssue('retry');
  return result;
}
