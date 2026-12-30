import { permittedSelection, shopScopes, type AgentScope } from './agentTools';
import { sidecarCall } from '../hooks/useSidecar';
import { canonicalUuid, counter, sameContext } from '../lib/remoteProtocol';
import { retainedWrite } from './buyerCommand';
import { connectAgent, listAgentConnections, readAgentRecords, revokeAgent } from './client';
import type {
  AgentReadResponse,
  AgentRead,
  AgentReceipt,
  AgentReview,
  ServiceContext,
  UserAccessResponse,
} from './generated/types.gen';
import type { InventorySession } from './inventorySession';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const commandHeaders = (id: string) => ({ ...headers, 'X-PCMRP-Command-Id': id });
const submittedContext = ({ instance_id, actor_sid }: ServiceContext) => ({
  instance_id,
  actor_sid,
});
const refused = (status?: number) =>
  !!status && [400, 401, 403, 404, 409, 422, 426].includes(status);
const native = <T = void>(params: Record<string, unknown>) =>
  sidecarCall<T>('service.agent', params);
type Session = Pick<InventorySession, 'getSnapshot' | 'getSource'>;
export type { AgentScope };
export type ConnectionAnswer = AgentReadResponse['answer'];

// A date alone (or a local time with no offset) cannot identify a live observation.
function serviceInstant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) === value.slice(0, 10)
  );
}

export function isShopAnswer(
  answer: ConnectionAnswer,
): answer is import('./generated/types.gen').AgentShopAnswer {
  return (
    'observed_at' in answer.source &&
    Object.keys(answer.source).length === 1 &&
    serviceInstant(answer.source.observed_at) &&
    !('quantity_basis' in answer) &&
    shopScopes.has(answer.records.tool)
  );
}
type LocalCall = Pick<AgentRead, 'query' | 'request_id'>;
export const validLocator = (value: string) =>
  /^[1-9]\d{0,9}-[0-9a-f]{12}$/.test(value) && Number(value.split('-')[0]) <= 4294967295;

export function permitsConnection(session: Session, access: UserAccessResponse | null) {
  const state = session.getSnapshot();
  const current = session.getSource();
  return !!(
    current &&
    state.online &&
    !state.blocked &&
    access &&
    current.role === access.role &&
    state.access?.role === access.role &&
    sameContext(current.context, access.context) &&
    sameContext(state.access.context, access.context) &&
    state.access.systems?.enabled.includes('agent-api') &&
    state.access.systems.revision === access.systems?.revision &&
    access.systems?.enabled.includes('agent-api')
  );
}

export async function reviewConnections(
  context: ServiceContext,
  team: boolean,
  signal: AbortSignal,
  after?: string,
) {
  if (after !== undefined && (!team || !canonicalUuid(after))) throw new Error('Invalid page');
  if (!(await native<boolean>({ action: 'available' }))) throw new Error('Unavailable');
  signal.throwIfAborted();
  const { data, response } = await listAgentConnections({
    headers,
    body: { expected_context: context, team, ...(after ? { after_connection_id: after } : {}) },
    signal,
  });
  if (
    response?.status !== 200 ||
    data?.contract !== 'companion-v1' ||
    !sameContext(context, data.context) ||
    !counter(data.revision, true) ||
    !counter(data.access_revision) ||
    !counter(data.system_revision) ||
    !Array.isArray(data.connections) ||
    data.connections.length > 20 ||
    typeof data.more_connections !== 'boolean' ||
    (data.more_connections && (!team || data.connections.length !== 20)) ||
    (!team && data.connections.length > 1) ||
    data.connections.some(
      (item) => !canonicalUuid(item.connection_id) || item.connection_id === after,
    ) ||
    new Set(data.connections.map((item) => item.connection_id)).size !== data.connections.length ||
    !Array.isArray(data.recent) ||
    data.recent.length > 20
  )
    throw new Error('Review unavailable');
  return data;
}

export async function revokeConnection(context: ServiceContext, connectionId: string) {
  if (!canonicalUuid(connectionId)) return false;
  const body = { expected_context: submittedContext(context), connection_id: connectionId };
  const signal = AbortSignal.timeout(10_000);
  return retainedWrite(
    'agent-revoke',
    body.expected_context,
    body,
    async (id) => {
      const { data, response } = await revokeAgent({ headers: commandHeaders(id), body, signal });
      if (refused(response?.status)) return false;
      // Throw inside retainedWrite so an ambiguous reply keeps the exact command for an explicit retry.
      if (
        response?.status !== 200 ||
        data?.contract !== 'companion-v1' ||
        !sameContext(data.context, body.expected_context) ||
        data.connection_id !== connectionId ||
        !counter(data.revision) ||
        data.expires_at !== null
      )
        throw new Error('Revocation unconfirmed');
      return true;
    },
    signal,
  );
}

type Options = {
  session: Session;
  access: UserAccessResponse;
  review: AgentReview;
  locator: string;
  scopes: AgentScope[];
  signal: AbortSignal;
  onReady: (receipt: AgentReceipt) => void;
  onAnswer: (answer: ConnectionAnswer) => void;
  onUnavailable?: () => void;
  onUnconfirmedStop?: (target: AgentReview['connections'][number]) => void;
};

type ConnectionCheck = Pick<Options, 'session' | 'access' | 'review' | 'scopes' | 'signal'>;

function checkSession(options: ConnectionCheck) {
  options.signal.throwIfAborted();
  const current = options.session.getSnapshot().access;
  if (
    !permitsConnection(options.session, options.access) ||
    !current ||
    !permittedSelection(current, options.scopes) ||
    (options.scopes.some((tool) => tool === 'find_procedures' || tool === 'procedure_steps') &&
      current.instruction_visibility !== options.access.instruction_visibility) ||
    !permittedSelection(options.access, options.scopes) ||
    !sameContext(options.review.context, options.access.context)
  )
    throw new Error('Access changed');
}

// The result identifies a record only. Check the live personal approval again
// before navigating. The Procedures reader authorizes the actual instruction.
export async function confirmProcedureAccess(
  options: ConnectionCheck,
  receipt: AgentReceipt,
  tool: 'find_procedures' | 'procedure_steps',
) {
  const { access, review, scopes, signal } = options;
  const expires = Date.parse(receipt.expires_at ?? '');
  checkSession(options);
  if (
    !sameContext(receipt.context, access.context) ||
    !scopes.includes(tool) ||
    !(expires > Date.now())
  )
    return false;
  const latest = await reviewConnections(access.context, false, signal);
  checkSession(options);
  const [grant] = latest.connections;
  return !!(
    grant &&
    grant.connection_id === receipt.connection_id &&
    latest.revision === receipt.revision &&
    latest.access_revision === review.access_revision &&
    latest.system_revision === review.system_revision &&
    serviceInstant(grant.expires_at) &&
    Date.parse(grant.expires_at) === expires &&
    expires > Date.now() &&
    Array.isArray(grant.scopes) &&
    grant.scopes.length === scopes.length &&
    scopes.every((scope) => grant.scopes.includes(scope))
  );
}

async function relay(options: Options, connectionId: string, call: LocalCall) {
  checkSession(options);
  if (!canonicalUuid(call.request_id) || !options.scopes.includes(call.query.tool)) {
    throw new Error('Invalid local call');
  }
  const { data, error, response } = await readAgentRecords({
    headers,
    body: {
      expected_context: options.access.context,
      connection_id: connectionId,
      request_id: call.request_id,
      query: call.query,
    },
    signal: AbortSignal.any([options.signal, AbortSignal.timeout(8_000)]),
  });
  // IPC can outlive cancellation. Recheck the active employee after every service round trip.
  checkSession(options);
  const source = options.session.getSource();
  if (
    data &&
    (response?.status !== 200 ||
      data.contract !== 'companion-v1' ||
      !sameContext(options.access.context, data.context) ||
      data.request_id !== call.request_id ||
      data.answer.records.tool !== call.query.tool)
  )
    throw new Error('Mismatched result');
  if (data) {
    const shop = shopScopes.has(call.query.tool);
    const result = data.answer;
    if (
      shop
        ? !isShopAnswer(result)
        : !('quantity_basis' in result) ||
          result.quantity_basis !== 'inventory units' ||
          'observed_at' in result.source ||
          !('generation_id' in result.source)
    ) {
      throw new Error('Unexpected answer source');
    }
  }
  const selectionChanged =
    data &&
    !isShopAnswer(data.answer) &&
    (data.answer.source.generation_id !== source?.generation_id ||
      data.answer.source.policy_revision !== source?.policy_revision);
  const failure = selectionChanged
    ? 'changed'
    : data
      ? null
      : error?.error === 'not_found'
        ? 'not_found'
        : error?.error === 'capacity'
          ? 'limited'
          : error?.error === 'agent_changed'
            ? 'changed'
            : error?.error === 'forbidden' || error?.error === 'unauthorized'
              ? 'denied'
              : 'unavailable';
  // Only the closed business answer crosses the pipe. Never forward an HTTP envelope, SID or headers.
  await native({
    action: 'reply',
    connection_id: connectionId,
    reply: { request_id: call.request_id, answer: failure ? null : data?.answer, error: failure },
  });
  checkSession(options);
  if (failure) options.onUnavailable?.();
  if (failure === 'denied' || failure === 'unavailable') throw new Error('Read failed');
  if (data && !failure) options.onAnswer(data.answer);
}

async function approve(options: Options) {
  const { access, locator, scopes, review } = options;
  const body = {
    expected_context: access.context,
    expected_revision: review.revision,
    expected_system_revision: review.system_revision,
    expected_access_revision: review.access_revision,
    scopes,
  };
  // Bind recovery to the original process and exact selection. Only a digest and command
  // ID survive a lost reply. The process code is never part of the service request.
  const signal = AbortSignal.timeout(10_000);
  const receipt = await retainedWrite(
    'agent-connect-' + locator,
    access.context,
    body,
    async (id) => {
      checkSession(options);
      const { data, response } = await connectAgent({ headers: commandHeaders(id), body, signal });
      if (refused(response?.status)) return null;
      if (
        response?.status !== 200 ||
        data?.contract !== 'companion-v1' ||
        !sameContext(data.context, access.context) ||
        !canonicalUuid(data.connection_id) ||
        !counter(data.revision) ||
        BigInt(data.revision) !== BigInt(body.expected_revision) + 1n ||
        !serviceInstant(data.expires_at)
      )
        throw new Error('Unconfirmed connection');
      return data;
    },
    signal,
  );
  if (!receipt) throw new Error('Connection refused');
  return receipt;
}

export async function runConnection(input: Options) {
  const options = {
    ...input,
    access: { ...input.access, context: submittedContext(input.access.context) },
    scopes: [...input.scopes].sort(),
  };
  checkSession(options);
  const { access, locator, scopes, signal } = options;
  if (!validLocator(locator)) {
    throw new Error('Invalid connection');
  }
  // Finish an already-sent approval even if the page closes, so we can revoke its exact receipt.
  const data = await approve(options);
  const connection_id = data.connection_id;
  let stopping: Promise<boolean> | undefined;
  const stop = () => {
    if (!stopping) {
      void native({ action: 'close', connection_id }).catch(() => {});
      stopping = revokeConnection(access.context, connection_id).catch(() => {
        options.onUnconfirmedStop?.({
          connection_id,
          scopes,
          employee: 'your connection',
          expires_at: data.expires_at!,
        });
        return false;
      });
    }
    return stopping;
  };
  signal.addEventListener('abort', stop, { once: true });
  let confirmed = false;
  try {
    checkSession(options);
    await native({ action: 'open', connection_id, locator, scopes });
    if (signal.aborted) await native({ action: 'close', connection_id });
    checkSession(options);
    options.onReady(data);
    while (!signal.aborted) {
      const call = await native<LocalCall | null>({ action: 'next', connection_id });
      checkSession(options);
      if (call) await relay(options, connection_id, call);
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    signal.removeEventListener('abort', stop);
    // A broken pipe can leave this signal live. Clear pending links even if
    // remote revocation stalls, and always finish closing the connection.
    try {
      options.onUnavailable?.();
    } finally {
      confirmed = await stop();
    }
  }
  if (!confirmed) throw new Error('Revocation unconfirmed');
}
