import { PageHelp, RecoveryHelp } from './guides/PageHelp';
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { RefreshCw, Unplug } from 'lucide-react';
import { AgentApprovalForm } from './AgentApprovalForm';
import {
  confirmProcedureAccess,
  permitsConnection,
  reviewConnections,
  revokeConnection,
  runConnection,
  validLocator,
  type AgentScope,
  isShopAnswer,
  type ConnectionAnswer,
} from './agentClient';
import { tools, permittedSelection } from './agentTools';
import type {
  AgentAuditEntry,
  AgentProcedure,
  AgentReceipt,
  AgentReview,
  UserAccessResponse,
} from './generated/types.gen';
import type { InventorySession } from './inventorySession';
import type { ProcedureLink } from './leanHooks';
import { leanId } from './leanValues';
import { counter } from '../lib/remoteProtocol';
import { useUiText } from './interfaceLanguage';
import { InventoryPartNavigation } from './partNavigation';
import { UserAccessContext } from './userAccess';
import './agentConnections.css';

const operation = (name: AgentAuditEntry['operation']) =>
  tools.find(([tool]) => tool === name)?.[1] ??
  (
    {
      connect: 'Allow access',
      revoke: 'Revoke access',
      review: 'Review connections',
      invalid: 'Request',
    } as Record<string, string>
  )[name] ??
  'Request';
const outcomes = {
  started: 'Started',
  released: 'Allowed',
  denied: 'Denied',
  changed: 'Review needed',
  replayed: 'Duplicate blocked',
  limited: 'Limit reached',
  not_found: 'No match',
  unavailable: 'Unavailable',
  invalid: 'Invalid request',
} satisfies Record<AgentAuditEntry['outcome'], string>;

const localTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
type Props = {
  active: boolean;
  session: InventorySession;
  onOpenProcedure?: (link: ProcedureLink) => void;
};
type Approval = AgentReview['connections'][number];

export default function AgentConnections({ active, session, onOpenProcedure }: Props) {
  const access = useContext(UserAccessContext);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  if (!active) return null;
  if (!access || !state.online || state.blocked || !permitsConnection(session, access)) {
    return (
      <p role="status" className="p-5">
        Sign in online with an employee account selected for Agent connections.
      </p>
    );
  }
  return (
    <Connections
      key={[
        access.context.instance_id,
        access.context.actor_sid,
        access.role,
        access.systems?.revision,
        access.instruction_visibility,
      ].join('/')}
      session={session}
      access={access}
      onOpenProcedure={onOpenProcedure}
    />
  );
}

function Connections({
  session,
  access,
  onOpenProcedure,
}: Omit<Props, 'active'> & { access: UserAccessResponse }) {
  const t = useUiText();
  const { instance_id, actor_sid } = access.context;
  const canReview = !!access.systems?.supervised.includes('agent-api');
  const [team, setTeam] = useState(false);
  const [boundaries, setBoundaries] = useState<string[]>([]);
  const after = boundaries.at(-1);
  const [review, setReview] = useState<AgentReview | null>(null);
  const [version, setVersion] = useState(0);
  const [locator, setLocator] = useState('');
  const [scopes, setScopes] = useState<AgentScope[]>([]);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState<AgentReceipt | null>(null);
  const [last, setLast] = useState<ConnectionAnswer | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [confirmId, setConfirmId] = useState('');
  const [pendingStop, setPendingStop] = useState<Approval | null>(null);
  const approvalHeading = useRef<HTMLHeadingElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const disconnectRef = useRef<HTMLButtonElement>(null);
  const pendingHeading = useRef<HTMLHeadingElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLButtonElement | null>(null);
  const focusAfterReview = useRef<'code' | 'approvals' | null>(null);
  const running = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const opening = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      running.current?.abort();
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void reviewConnections({ instance_id, actor_sid }, team, controller.signal, after)
      .then((value) => {
        if (!controller.signal.aborted) setReview(value);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setError('Connections could not verify access. Use the enrolled main window and refresh.');
        void session.refreshAccess();
      });
    return () => controller.abort();
  }, [instance_id, actor_sid, session, team, version, after]);

  useLayoutEffect(() => {
    if (pendingStop && !busy) pendingHeading.current?.focus();
    else if (active) disconnectRef.current?.focus();
  }, [active, pendingStop, busy]);

  useLayoutEffect(() => {
    if (confirmId) cancelRef.current?.focus();
    else {
      returnTo.current?.focus();
      returnTo.current = null;
    }
  }, [confirmId]);

  useLayoutEffect(() => {
    if (!review || pendingStop) return;
    if (focusAfterReview.current === 'code') codeRef.current?.focus();
    if (focusAfterReview.current === 'approvals') approvalHeading.current?.focus();
    focusAfterReview.current = null;
  }, [review, pendingStop]);

  function refresh(pages: string[] = []) {
    setBoundaries(pages);
    setReview(null);
    setConfirmId('');
    setVersion((v) => v + 1);
  }

  function showPage(pages: string[]) {
    focusAfterReview.current = 'approvals';
    setMessage('');
    setError('');
    refresh(pages);
  }

  function cancelOpen() {
    opening.current?.abort();
    opening.current = null;
    if (mounted.current) setChecking(false);
  }

  function forgetShopAnswer() {
    cancelOpen();
    // Keep the existing Inventory shortcut after disconnect. It opens a fresh part lookup.
    if (mounted.current) setLast((value) => (value && isShopAnswer(value) ? null : value));
  }

  async function openInstruction(item: AgentProcedure) {
    const connection = running.current;
    if (
      !connection ||
      connection.signal.aborted ||
      !onOpenProcedure ||
      !active ||
      !review ||
      opening.current ||
      !last ||
      !isShopAnswer(last)
    )
      return;
    const records = last.records;
    if (
      (records.tool !== 'find_procedures' && records.tool !== 'procedure_steps') ||
      (records.tool === 'find_procedures' ? !records.items.includes(item) : records !== item)
    )
      return;
    const request = new AbortController();
    opening.current = request;
    setChecking(true);
    const signal = AbortSignal.any([connection.signal, request.signal, AbortSignal.timeout(8_000)]);
    const allowed = await confirmProcedureAccess(
      { session, access, review, scopes, signal },
      active,
      records.tool,
    ).catch(() => false);
    if (!mounted.current || opening.current !== request || running.current !== connection) return;
    opening.current = null;
    setChecking(false);
    if (!allowed || signal.aborted || !permitsConnection(session, access)) {
      setError(t('Access changed. This view has been cleared.'));
      connection.abort();
      return;
    }
    // Leave the answer, approval and tool data here. The workspace captures Back
    // and revokes the connection as this screen closes.
    onOpenProcedure({ procedureId: item.procedure_id, revision: item.revision });
  }

  async function begin(event: FormEvent) {
    event.preventDefault();
    if (
      busy ||
      pendingStop ||
      !review ||
      !validLocator(locator) ||
      !permittedSelection(access, scopes) ||
      team ||
      running.current
    )
      return;
    const controller = new AbortController();
    running.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(600_000)]);
    setBusy(true);
    setMessage('Checking the process code and your access…');
    setLast(null);
    setError('');
    let stopUnconfirmed = false;
    let expiry: number | undefined;
    signal.addEventListener('abort', forgetShopAnswer, { once: true });
    try {
      await runConnection({
        session,
        access,
        review,
        locator,
        scopes,
        signal,
        onReady: (receipt) => {
          const remaining = Date.parse(receipt.expires_at ?? '') - Date.now();
          if (!(remaining > 0)) {
            controller.abort();
            return;
          }
          expiry = window.setTimeout(() => controller.abort(), Math.min(remaining, 600_000));
          setActive(receipt);
          setLocator('');
          setMessage('Connected. Keep this page open while the agent reads.');
        },
        onAnswer: (answer) => {
          cancelOpen();
          setLast(answer);
        },
        onUnavailable: forgetShopAnswer,
        onUnconfirmedStop: (target) => {
          stopUnconfirmed = true;
          if (mounted.current) setPendingStop(target);
        },
      });
      if (mounted.current) setMessage('Disconnected. Access has ended.');
    } catch {
      if (!mounted.current) return;
      setMessage('');
      if (stopUnconfirmed) return;
      setError(
        'The connection could not continue. Check the list below, revoke any remaining access and request a new code.',
      );
      void session.refreshAccess();
    } finally {
      window.clearTimeout(expiry);
      signal.removeEventListener('abort', forgetShopAnswer);
      forgetShopAnswer();
      running.current = null;
      if (mounted.current) {
        setBusy(false);
        setActive(null);
        setLocator('');
        setScopes([]);
        focusAfterReview.current = 'code';
        refresh();
      }
    }
  }

  async function revoke(target: Approval) {
    if (busy || !review || (pendingStop && pendingStop.connection_id !== target.connection_id))
      return;
    setBusy(true);
    setError('');
    setMessage('Revoking access…');
    const ok = await revokeConnection(access.context, target.connection_id).catch(() => undefined);
    if (!mounted.current) return;
    setPendingStop(ok === undefined ? target : null);
    setMessage(ok ? 'Access revoked.' : '');
    if (ok === false) {
      setError('Revocation was refused. Check current access and review the latest approvals.');
      void session.refreshAccess();
    }
    setBusy(false);
    focusAfterReview.current = 'approvals';
    refresh(boundaries);
  }

  return (
    <section className="agent-connections" aria-labelledby="agent-title">
      <div className="agent-content">
        <header className="agent-line">
          <div>
            <h1 id="agent-title">Agent connections</h1>
            <p>
              Choose which tools a local AI agent can use under your sign-in. It can read records
              only.
            </p>
          </div>
          <PageHelp title="Agent connections" />
          <button
            type="button"
            className="settings-button"
            disabled={busy}
            onClick={() => {
              setError('');
              refresh();
            }}
          >
            <RefreshCw size={15} aria-hidden="true" /> Refresh
          </button>
        </header>
        {canReview && (
          <label className="agent-switch">
            <input
              type="checkbox"
              checked={team}
              disabled={busy || !!pendingStop}
              onChange={(e) => {
                setTeam(e.target.checked);
                setMessage('');
                setError('');
                setLast(null);
                setLocator('');
                setScopes([]);
                refresh();
              }}
            />
            Review team access as a supervisor
          </label>
        )}
        <p role="status">{message || (!review && !error ? 'Checking access…' : '')}</p>
        {error && <p role="alert">{error}</p>}
        {pendingStop && (
          <section className="agent-panel" aria-labelledby="agent-stop-title">
            <h2 id="agent-stop-title" ref={pendingHeading} tabIndex={-1}>
              Check revocation
            </h2>
            <p role="alert">
              Companion could not confirm revocation for {pendingStop.employee}. A retry applies
              only to this approval, even if a newer approval appears.{' '}
              <RecoveryHelp topic="trouble-agent-api" />
            </p>
            <p>
              {pendingStop.scopes.map(operation).join(' · ')} · Original expiry{' '}
              {localTime(pendingStop.expires_at)}
            </p>
            <div className="agent-line">
              <button
                type="button"
                className="settings-button"
                disabled={busy || !review}
                onClick={() => void revoke(pendingStop)}
              >
                Retry revocation
              </button>
              <button
                type="button"
                className="settings-button"
                disabled={busy}
                onClick={() => {
                  setPendingStop(null);
                  setError('');
                  setMessage('');
                  focusAfterReview.current = 'approvals';
                  refresh(boundaries);
                }}
              >
                Review approvals instead
              </button>
            </div>
          </section>
        )}
        {!team && review && !pendingStop && (
          <div className="agent-panel">
            {active ? (
              <>
                <div className="agent-line">
                  <div>
                    <h2>Connected until {localTime(active.expires_at!)}</h2>
                    <p>{scopes.map(operation).join(' · ')}</p>
                  </div>
                  <button
                    type="button"
                    className="settings-button"
                    ref={disconnectRef}
                    onClick={() => {
                      setMessage('Disconnecting…');
                      running.current?.abort();
                    }}
                  >
                    <Unplug size={16} aria-hidden="true" /> Disconnect
                  </button>
                </div>
                <p>
                  Leaving this page stops the local connection. An agent may retain answers it
                  already received.
                </p>
              </>
            ) : (
              <AgentApprovalForm
                access={access}
                busy={busy}
                replacing={review.connections.length > 0}
                locator={locator}
                scopes={scopes}
                codeRef={codeRef}
                setLocator={setLocator}
                setScopes={setScopes}
                begin={begin}
              />
            )}
            {last && (!isShopAnswer(last) || active) && (
              <LastAnswer
                answer={last}
                onInstruction={active && onOpenProcedure ? openInstruction : undefined}
                checking={checking}
              />
            )}
          </div>
        )}
        {review && !active && !pendingStop && (
          <div className="agent-panel">
            <h2 ref={approvalHeading} tabIndex={-1}>
              {team ? 'Team approvals' : 'Your active approvals'}
              {team && <span className="sr-only">, page {boundaries.length + 1}</span>}
            </h2>
            {!review.connections.length && (
              <p>{after ? 'No more approvals on this page.' : 'No active approvals.'}</p>
            )}
            {review.connections.map((item) => (
              <div key={item.connection_id} className="agent-line agent-approval">
                <div id={'agent-approval-' + item.connection_id}>
                  <strong>{item.employee}</strong> · Expires {localTime(item.expires_at)}
                  <p>{item.scopes.map(operation).join(' · ')}</p>
                </div>
                <button
                  type="button"
                  className="settings-button"
                  disabled={busy}
                  hidden={confirmId === item.connection_id}
                  aria-label={'Revoke access for ' + item.employee}
                  aria-describedby={'agent-approval-' + item.connection_id}
                  onClick={(event) => {
                    returnTo.current = event.currentTarget;
                    setConfirmId(item.connection_id);
                  }}
                >
                  Revoke
                </button>
                {confirmId === item.connection_id && (
                  <div
                    className="agent-confirm"
                    role="group"
                    aria-label={'Stop access for ' + item.employee + '?'}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && !busy) {
                        e.preventDefault();
                        e.stopPropagation();
                        setConfirmId('');
                      }
                    }}
                  >
                    <span>Stop access for {item.employee}?</span>
                    <button
                      type="button"
                      className="settings-button"
                      disabled={busy}
                      ref={cancelRef}
                      onClick={() => setConfirmId('')}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="settings-button"
                      disabled={busy}
                      aria-describedby={'agent-approval-' + item.connection_id}
                      onClick={() => void revoke(item)}
                    >
                      Confirm revocation
                    </button>
                  </div>
                )}
              </div>
            ))}
            {team && (after || review.more_connections) && (
              <nav className="agent-line" aria-label="Team approval pages">
                <button
                  type="button"
                  className="settings-button"
                  disabled={busy || !after}
                  onClick={() => showPage(boundaries.slice(0, -1))}
                >
                  Previous approvals
                </button>
                <span>Page {boundaries.length + 1} · Newest first</span>
                <button
                  type="button"
                  className="settings-button"
                  disabled={busy || !review.more_connections}
                  onClick={() => {
                    const lastId = review.connections.at(-1)?.connection_id;
                    if (!lastId || !review.more_connections) return;
                    showPage([...boundaries, lastId]);
                  }}
                >
                  Next approvals
                </button>
              </nav>
            )}
          </div>
        )}
        {review && (
          <div className="agent-history">
            <h2>{team ? 'Recent team activity' : 'Your recent activity'}</h2>
            {active && <p>History refreshes when you disconnect.</p>}
            {!review.recent.length ? (
              <p>No activity recorded.</p>
            ) : (
              <div
                className="overflow-x-auto"
                role="region"
                aria-label="Connection activity"
                tabIndex={0}
              >
                <table>
                  <caption className="sr-only">Last 20 connection and tool events</caption>
                  <thead>
                    <tr>
                      <th scope="col">When</th>
                      {team && <th scope="col">Employee</th>}
                      <th scope="col">Action</th>
                      <th scope="col">Outcome</th>
                      <th scope="col">Generation</th>
                    </tr>
                  </thead>
                  <tbody>
                    {review.recent.map((row) => (
                      <tr key={row.event_id}>
                        <td>
                          <time dateTime={row.occurred_at}>{localTime(row.occurred_at)}</time>
                        </td>
                        {team && <td>{row.employee}</td>}
                        <td>{operation(row.operation)}</td>
                        <td>{outcomes[row.outcome]}</td>
                        <td>
                          {row.generation_id ? (
                            <details>
                              <summary>
                                <code>{row.generation_id.slice(0, 12)}</code>
                                <span className="sr-only">, show full inventory generation</span>
                              </summary>
                              <span className="agent-generation">{row.generation_id}</span>
                            </details>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export function LastAnswer({
  answer,
  onInstruction,
  checking,
}: {
  answer: ConnectionAnswer;
  onInstruction?: (item: AgentProcedure) => void;
  checking?: boolean;
}) {
  const open = useContext(InventoryPartNavigation);
  const t = useUiText();
  if (isShopAnswer(answer)) {
    const result = answer.records;
    const instructions =
      result.tool === 'find_procedures'
        ? result.items
        : result.tool === 'procedure_steps'
          ? [result]
          : [];
    return (
      <div className="agent-last">
        <h3>Last answer · {result.screen}</h3>
        <p>
          {operation(result.tool)} · {localTime(answer.source.observed_at)}
        </p>
        {result.tool === 'find_procedures' && (
          <p>
            {result.items.length} approved procedures shared
            {result.truncated ? ' · More matches available' : ''}
          </p>
        )}
        {result.tool === 'procedure_steps' && (
          <>
            <p>
              {result.procedure_id} · Revision {result.revision} ·{' '}
              {result.steps.length === 1
                ? 'Step ' + result.steps[0].number
                : 'Steps ' + result.steps[0].number + '–' + result.steps.at(-1)!.number}{' '}
              of {result.total}
              {result.next_step !== null && ' · Next step ' + result.next_step}
            </p>
            <p>Only text was shared. Open Procedures for the complete instructions and checks.</p>
          </>
        )}
        {onInstruction && instructions.length > 0 && (
          <ul className="grid gap-2" aria-busy={checking}>
            {instructions.map((item) =>
              typeof item.procedure_id === 'string' &&
              leanId.test(item.procedure_id) &&
              counter(item.revision) ? (
                <li className="agent-line" key={item.procedure_id + '/' + item.revision}>
                  <span>
                    {item.title} · {item.station}
                  </span>
                  <button
                    type="button"
                    className="settings-button"
                    disabled={checking}
                    onClick={() => onInstruction(item)}
                  >
                    {t('Open')} {item.procedure_id} {t('· Revision')} {item.revision}
                  </button>
                </li>
              ) : null,
            )}
          </ul>
        )}
        {result.tool === 'skills_coverage' && (
          <p>
            {result.skill_id} · {result.current} of {result.targets} current · {result.gaps} gaps
          </p>
        )}
        {result.tool === 'kanban_card' && (
          <p>
            {result.card_id} · {result.area} / {result.bin} · {result.part_number}
          </p>
        )}
      </div>
    );
  }
  const { source, records } = answer;
  const parts =
    records.tool === 'find_inventory'
      ? records.items.map((item) => item.part_number)
      : [records.part_number];
  const returned =
    records.tool === 'find_inventory'
      ? records.items.length
      : records.tool === 'work_order_components'
        ? records.components.length
        : records.tool === 'explain_demand'
          ? records.demands.length
          : 1;
  const unknownUnit =
    records.tool === 'find_inventory'
      ? records.items.some((row) => !row.stock_unit)
      : records.tool === 'work_order_components'
        ? !records.assembly_stock_unit || records.components.some((row) => !row.stock_unit)
        : !records.stock_unit;
  return (
    <div className="agent-last">
      <h3>Last answer · {records.screen}</h3>
      <p>
        {operation(records.tool)} · {returned} {returned === 1 ? 'row' : 'rows'} shared
      </p>
      <p>
        Planning date {source.business_date} · Policy {source.policy_revision}
      </p>
      {(source.is_stale || source.offline) && (
        <p className="agent-warning">The source was stale or offline.</p>
      )}
      {unknownUnit && (
        <p className="agent-warning">
          A stock unit is unknown. Check the unit in Inventory before using the quantity.
        </p>
      )}
      <p>
        Generation <code>{source.generation_id}</code>
      </p>
      {'truncated' in records && records.truncated && (
        <p>
          The agent received only the first {returned} of {records.total} rows.
        </p>
      )}
      {parts.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {parts.map((part) =>
            open ? (
              <button
                type="button"
                key={part}
                className="settings-button"
                onClick={() => open(part)}
              >
                Check {part} in Inventory
              </button>
            ) : (
              <strong key={part}>{part}</strong>
            ),
          )}
        </div>
      )}
    </div>
  );
}
