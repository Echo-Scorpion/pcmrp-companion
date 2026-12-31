import { validTagSettings } from '../service/sharedTags/selection';
import { counter, isContext, record, sameContext } from '../lib/remoteProtocol';
import type {
  KanbanPhoneQuery,
  KanbanPhoneView,
  LeanReceipt,
  ServiceContext,
} from '../service/generated/types.gen';
import { captionKeys } from '../service/kanbanLabels';
import type { Card, KanbanHeadings } from '../service/kanbanClient';
import { cardProblem } from '../service/kanbanCards';
import { leanId, leanLabel } from '../service/leanValues';
import type { SavePlan } from './draft';

export type PhoneView = Omit<KanbanPhoneView, 'headings' | 'card'> & {
  headings: KanbanHeadings;
  card: Card | null;
};
export type Query = Omit<KanbanPhoneQuery, 'expected_context'>;
export type Notice =
  | 'access'
  | 'invalid'
  | 'changed'
  | 'pending'
  | 'pull'
  | 'link'
  | 'large'
  | 'retry'
  | 'switch'
  | 'empty'
  | 'number'
  | 'photo'
  | 'expired';
export class PhoneIssue extends Error {
  readonly code: Notice;
  constructor(code: Notice) {
    super(code);
    this.code = code;
  }
}
type Path = 'session' | 'card' | 'save-card';
async function post(
  path: Path,
  body: string,
  signal: AbortSignal,
  send: typeof fetch,
  account?: ServiceContext,
  id?: string,
) {
  signal.throwIfAborted();
  if (new TextEncoder().encode(body).length > 256 * 1024) throw new PhoneIssue('large');
  const headers = new Headers({
    'Content-Type': 'application/json',
    'X-PCMRP-Contract': 'companion-v1',
  });
  if (id) headers.set('X-PCMRP-Command-Id', id);
  try {
    const response = await send('/capture/api/' + path, {
      method: 'POST',
      body,
      headers,
      credentials: 'same-origin',
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'same-origin',
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    });
    if ([401, 403, 404, 410, 426].includes(response.status)) throw new PhoneIssue('access');
    if (response.status === 409) {
      const reason = (await response.json())?.error;
      if (reason === 'context_changed') throw new PhoneIssue('switch');
      if (reason === 'kanban_pending') throw new PhoneIssue('pending');
      if (reason === 'lean_open_pull') throw new PhoneIssue('pull');
      if (reason === 'lean_not_approved') throw new PhoneIssue('link');
      if (['kanban_policy', 'stale_lean', 'lean_missing'].includes(reason))
        throw new PhoneIssue('changed');
      throw new PhoneIssue('retry');
    }
    if ([400, 413, 422].includes(response.status)) throw new PhoneIssue('invalid');
    if (
      response.status !== 200 ||
      !response.headers.get('content-type')?.startsWith('application/json')
    )
      throw new PhoneIssue('retry');
    const value: unknown = await response.json();
    signal.throwIfAborted();
    if (!record(value) || value.contract !== 'companion-v1' || !isContext(value.context))
      throw new PhoneIssue('retry');
    if (account && !sameContext(account, value.context)) throw new PhoneIssue('switch');
    return { ...value, context: value.context };
  } catch (reason) {
    signal.throwIfAborted();
    throw reason instanceof PhoneIssue ? reason : new PhoneIssue('retry');
  }
}

function validHeadings(input: unknown): input is KanbanHeadings {
  return (
    record(input) &&
    captionKeys.every(
      (key) => input[key] == null || (typeof input[key] === 'string' && leanLabel(input[key], 24)),
    ) &&
    ['trigger', 'refill', 'source', 'purchase'].every(
      (key) => typeof input[key] === 'string' && leanLabel(input[key], 24),
    )
  );
}
function validView(value: PhoneView, query: Query) {
  const { card } = value;
  if (
    value.card_id !== query.card_id ||
    !counter(value.policy_revision, true) ||
    !validHeadings(value.headings) ||
    !validTagSettings(value.tag_settings) ||
    ![value.purchasing, value.procedures, value.approval_required].every(
      (flag) => typeof flag === 'boolean',
    ) ||
    !Array.isArray(value.restricted_tags) ||
    !value.restricted_tags.every((tag) => typeof tag === 'string' && leanLabel(tag, 28))
  )
    return false;
  if (query.intent === 'new') return card === null && value.version === '0';
  if (
    !card ||
    card.retired ||
    card.card_id !== query.card_id ||
    !counter(value.version) ||
    (query.label_version && value.version !== query.label_version) ||
    (card.supplier && !value.purchasing) ||
    (card.design?.headings && !validHeadings(card.design.headings))
  )
    return false;
  if (
    card.photo &&
    (!['image/jpeg', 'image/png'].includes(card.photo.mime) ||
      typeof card.photo.data !== 'string' ||
      !card.photo.data.length ||
      card.photo.data.length > 160000 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(card.photo.data))
  )
    return false;
  try {
    return !cardProblem(card);
  } catch {
    return false;
  }
}

export async function checkSession(
  signal: AbortSignal,
  account?: ServiceContext,
  send: typeof fetch = fetch,
) {
  return (await post('session', '{}', signal, send, account)).context;
}
export async function openCard(
  query: Query,
  signal: AbortSignal,
  send: typeof fetch = fetch,
  account?: ServiceContext,
) {
  if (
    !leanId.test(query.card_id) ||
    !['edit', 'new'].includes(query.intent) ||
    (query.label_version != null && (query.intent !== 'edit' || !counter(query.label_version)))
  )
    throw new PhoneIssue('number');
  const expected_context = await checkSession(signal, account, send);
  const { card_id, intent, label_version } = query;
  const body: KanbanPhoneQuery = { card_id, intent, label_version, expected_context };
  const value = (await post(
    'card',
    JSON.stringify(body),
    signal,
    send,
    expected_context,
  )) as unknown as PhoneView;
  if (!validView(value, query)) throw new PhoneIssue('changed');
  return value;
}

export async function verifyCurrent(
  view: PhoneView,
  signal: AbortSignal,
  send: typeof fetch = fetch,
) {
  const current = await openCard(
    {
      card_id: view.card_id,
      intent: view.card ? 'edit' : 'new',
      label_version: view.card ? view.version : undefined,
    },
    signal,
    send,
    view.context,
  );
  if (
    current.policy_revision !== view.policy_revision ||
    current.purchasing !== view.purchasing ||
    current.procedures !== view.procedures ||
    current.approval_required !== view.approval_required ||
    current.tag_settings?.revision !== view.tag_settings?.revision ||
    JSON.stringify(current.restricted_tags) !== JSON.stringify(view.restricted_tags)
  )
    throw new PhoneIssue('changed');
}

export async function sendCard(plan: SavePlan, signal: AbortSignal, send: typeof fetch = fetch) {
  const result = (await post(
    'save-card',
    plan.body,
    signal,
    send,
    plan.context,
    plan.id,
  )) as unknown as LeanReceipt;
  if (
    result.reference !== plan.cardId ||
    result.card_results !== undefined ||
    !counter(result.revision) ||
    result.outcome !== (plan.review ? 'kanban_submitted' : 'saved') ||
    (!plan.review && BigInt(result.revision) !== BigInt(plan.version) + 1n)
  )
    throw new PhoneIssue('retry');
  return result;
}
