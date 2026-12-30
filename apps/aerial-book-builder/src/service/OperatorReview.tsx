import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { CompanyNavigation } from './companyLinks';
import { ClipboardList, X } from 'lucide-react';
import { sameContext } from '../lib/remoteProtocol';
import type { InventorySession } from './inventorySession';
import { hasPermission } from './userAccess';
import type { ReviewEntry } from './operatorRecovery';
import type { TraceTarget } from './partTrace';
import type { ServiceContext } from './generated/types.gen';
import './operatorReview.css';

const RecoveryList = lazy(() => import('./RecoveryList'));
const PartTrace = lazy(() => import('./PartTraceView'));
const Readiness = lazy(() => import('./OperatorReadinessView'));
const ShopReminders = lazy(() => import('./shopReminders/ShopReminders'));
export type OpenReview = (entry: ReviewEntry | TraceTarget, context: ServiceContext) => void;

export function OperatorReview({
  session,
  open,
  canOpenInventory,
}: {
  session: InventorySession;
  open: OpenReview;
  canOpenInventory: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [shown, setShown] = useState(false);
  const [page, setPage] = useState<'work' | 'trace' | 'readiness' | 'reminders'>('work');
  const navigation = useContext(CompanyNavigation);
  const online = useSyncExternalStore(session.subscribe, () => {
    const state = session.getSnapshot();
    return state.online && !state.blocked;
  });
  const [pin, setPin] = useState<string>();
  const [counts, setCounts] = useState<{ checks?: number; courses?: number }>({});
  const count = useCallback((area: 'checks' | 'courses', value?: number) => {
    setCounts((previous) => (previous[area] === value ? previous : { ...previous, [area]: value }));
  }, []);
  const source = useSyncExternalStore(session.subscribe, session.getSource);
  const access = useSyncExternalStore(session.subscribe, () => session.getSnapshot().access);
  const verified =
    source && access && source.role === access.role && sameContext(source.context, access.context);
  const administrator = verified && access.role === 'Administrator';
  const showReadiness = administrator && page === 'readiness';
  const checks = navigation?.enabled.includes('procedures') === true;
  const courses = navigation?.enabled.includes('skills') === true;
  const eligible = verified && online && navigation && (checks || courses);
  const identity = eligible
    ? JSON.stringify([source.context, access.role, access.systems, access.instruction_visibility])
    : undefined;
  const pinned = !!identity && pin === identity;
  const showReminders = !!eligible && shown && page === 'reminders';
  const visibleCounts = [checks ? counts.checks : 0, courses ? counts.courses : 0];
  const paused = visibleCounts.includes(-1);
  const total =
    visibleCounts[0] === undefined || visibleCounts[1] === undefined
      ? undefined
      : visibleCounts[0] + visibleCounts[1];
  function onOpen(entry: ReviewEntry | TraceTarget) {
    if (!source || !sameContext(session.getSource()?.context, source.context)) return;
    dialog.current?.close();
    open(entry, source.context);
  }
  return (
    <>
      <button
        type="button"
        className="workspace-nav-button workspace-suggest-button"
        title={
          pinned && paused ? 'Reminders paused — open Shop reminders to check' : 'Review my work'
        }
        aria-label="Review my work"
        aria-describedby={
          pinned && (paused || total !== undefined) ? 'shop-reminder-count' : undefined
        }
        aria-haspopup="dialog"
        onClick={() => {
          setPage(pinned && (paused || !!total) ? 'reminders' : 'work');
          setShown(true);
          dialog.current?.showModal();
        }}
      >
        <ClipboardList size={17} aria-hidden="true" />
        <span>Review my work</span>
        {pinned && (paused || total !== undefined) && (
          <strong id="shop-reminder-count" className="operator-due-count">
            <b aria-hidden>{paused ? '!' : total}</b>
            <em className="operator-sr">
              {paused ? 'Reminder updates paused' : total + ' unfinished checks and lessons'}
            </em>
          </strong>
        )}
      </button>
      <dialog
        ref={dialog}
        className="operator-review"
        aria-labelledby="operator-review-title"
        onClose={() => setShown(false)}
      >
        <header>
          <h2 id="operator-review-title">Review my work</h2>
          <button
            type="button"
            className="settings-button"
            aria-label="Close review"
            onClick={() => dialog.current?.close()}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        {shown &&
          (verified ? (
            <>
              <div role="group" aria-label="Review area" className="operator-pages">
                <button
                  type="button"
                  className="settings-button"
                  aria-pressed={page !== 'trace' && !showReadiness && !showReminders}
                  onClick={() => setPage('work')}
                >
                  Pending work
                </button>
                {eligible && (
                  <button
                    type="button"
                    className="settings-button"
                    aria-pressed={showReminders}
                    onClick={() => setPage('reminders')}
                  >
                    Shop reminders
                  </button>
                )}
                <button
                  type="button"
                  className="settings-button"
                  aria-pressed={page === 'trace'}
                  onClick={() => setPage('trace')}
                >
                  Part history
                </button>
                {administrator && (
                  <button
                    type="button"
                    className="settings-button"
                    aria-pressed={page === 'readiness'}
                    onClick={() => setPage('readiness')}
                  >
                    Recovery readiness
                  </button>
                )}
              </div>
              <Suspense
                key={JSON.stringify([source.context, access.role, access.permissions, page])}
                fallback={<p role="status">Opening your review…</p>}
              >
                {showReminders ? null : showReadiness ? (
                  <Readiness session={session} context={source.context} />
                ) : page === 'trace' ? (
                  <PartTrace
                    session={session}
                    context={source.context}
                    buying={access.permissions.purchasing === true}
                    canOpenInventory={canOpenInventory}
                    onOpen={onOpen}
                  />
                ) : (
                  <RecoveryList
                    session={session}
                    context={source.context}
                    buying={access.permissions.purchasing === true}
                    receiving={hasPermission(source, access, 'receive_purchases')}
                    onOpen={onOpen}
                  />
                )}
              </Suspense>
            </>
          ) : (
            <p role="status">Connect and check your access to review your work.</p>
          ))}
        {identity && navigation && (pinned || showReminders) && (
          <Suspense fallback={showReminders ? <p role="status">Checking reminders…</p> : null}>
            <ShopReminders
              key={identity}
              open={showReminders}
              session={session}
              checks={checks}
              courses={courses}
              pinned={pinned}
              count={count}
              changePin={(enabled) => setPin(enabled ? identity : undefined)}
              go={(target) => {
                if (!source || !sameContext(session.getSource()?.context, source.context)) return;
                dialog.current?.close();
                navigation.open(target);
              }}
            />
          </Suspense>
        )}
      </dialog>
    </>
  );
}
