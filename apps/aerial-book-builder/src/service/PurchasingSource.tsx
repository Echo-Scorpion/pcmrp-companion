import { RecoveryHelp } from './guides/PageHelp';
import { useContext, useEffect, useState, type ReactNode } from 'react';
import type { SourceCheck } from './generated/types.gen';
import type { PurchasingPlan } from './purchasingPlan';
import { RefreshSourceContext, sourceCheckText, type LiveSourceCheck } from './sourceCheck';

function ageText(minutes: number) {
  if (!Number.isFinite(minutes) || minutes < 0) return 'Age unknown';
  if (minutes === 0) return 'Under 1 min old';
  if (minutes < 60) return `${minutes} min old`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr ${minutes % 60} min old`;
  const days = Math.floor(minutes / 1440);
  return `${days} day${days === 1 ? '' : 's'} old`;
}

function CaptureAge({ captured }: { captured: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const stamp = new Date(captured);
  return (
    <time dateTime={captured} title={`Captured ${stamp.toLocaleString()}`}>
      {ageText(Math.floor((now - stamp.getTime()) / 60_000))}
    </time>
  );
}

function checkLabel(check?: SourceCheck | null) {
  if (!check) return 'Check unavailable';
  if (check.outcome === 'failed') return 'Check failed';
  if (check.outcome === 'unverified') return 'Check unverified';
  if (check.overdue) return 'Check overdue';
  return check.outcome === 'unchanged' ? 'Checked, unchanged' : 'Published';
}

export function PurchasingSource({
  plan,
  observation,
  printing,
  confirmed,
  hasError,
  status,
}: {
  plan: PurchasingPlan;
  observation: LiveSourceCheck | null;
  printing: boolean;
  confirmed: boolean;
  hasError: boolean;
  status: ReactNode;
}) {
  const refresh = useContext(RefreshSourceContext);
  const [loading, setLoading] = useState(false);
  const { last_load: captured, offline, is_stale: stale } = plan.freshness;
  const check = observation?.check;
  // Only the service judges verification age. An old capture can still be checked unchanged.
  const paused = check?.overdue || check?.outcome === 'failed' || check?.outcome === 'unverified';
  const warning = paused || !check || offline;
  const recovery = warning && (
    <>
      <span className="mrp-check">
        {paused
          ? 'PO issue and amendments paused. Wait for a successful check or contact support.'
          : 'Verify the source with support before issuing or amending POs.'}
      </span>
      {paused && <RecoveryHelp topic="source-check" />}
      {refresh && (
        <button
          type="button"
          className="mrp-retry"
          title="Reload Inventory and the latest scheduled source check"
          disabled={loading}
          onClick={() => {
            setLoading(true);
            void refresh().finally(() => setLoading(false));
          }}
        >
          {loading ? 'Refreshing…' : 'Refresh Inventory'}
        </button>
      )}
    </>
  );
  return (
    <div className="mrp-plan-status" role="group" aria-label="Planning source">
      <span>Planning date {plan.asOf}</span>
      <span>
        <span title={`Source generation ${plan.generation}`}>
          Source {plan.generation.slice(0, 10)}
        </span>
        {' · '}
        {captured && Number.isFinite(Date.parse(captured)) ? (
          printing ? (
            `Data as of ${new Date(captured).toLocaleString()}`
          ) : (
            <CaptureAge key={captured} captured={captured} />
          )
        ) : (
          'Age unknown'
        )}
      </span>
      <span>Policy revision {plan.revision}</span>
      <span
        className={warning ? 'mrp-check' : undefined}
        title={observation ? sourceCheckText(observation) : undefined}
      >
        {offline ? 'Source offline · ' : stale && !check && 'Stale capture · '}
        {printing && observation ? (
          sourceCheckText(observation)
        ) : (
          <>
            {checkLabel(check)}
            {check?.checked_at && (
              <time dateTime={check.checked_at}>
                {' · '}
                {new Date(check.checked_at).toLocaleString()}
              </time>
            )}
          </>
        )}
      </span>
      {(status || recovery || confirmed) && !printing && (
        <div className="mrp-source-message" role={hasError ? 'alert' : 'status'}>
          {confirmed && <span className="mrp-confirmed">Change confirmed. </span>}
          {status || recovery}
        </div>
      )}
    </div>
  );
}
