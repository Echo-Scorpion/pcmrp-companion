import { useReceiptCounts } from './sessionWork';
import { useContext, useMemo, useState, useSyncExternalStore } from 'react';
import { CalendarRange, CircleHelp, Plus, RefreshCw, X } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { LookupDialog } from './LookupDialog';
import { PlanningSources, PlanningSaved } from './PlanningSources';
import { PlanComparison, PlanningMaterials } from './PlanningMaterials';
import { PlanningChanges, PlanningReview } from './PlanningReview';
import { PlanningCenters } from './PlanningCenters';
import { PlanningReleases } from './PlanningReleases';
import { UserAccessContext } from './userAccess';
import { scheduleClient } from './scheduleClient';
import { canPlan, describeReason, demandKind } from './planningDraft';
import { usePlanning, type PlannerProps } from './usePlanning';
import type { InventorySession } from './inventorySession';
import type { UserAccessResponse } from './generated/types.gen';
import './productionPlanning.css';

type Props = { session: InventorySession; active: boolean; onHelp?: () => void };
type Authenticated = Props & Pick<PlannerProps, 'source'> & { access: UserAccessResponse };

const panels = [
  ['materials', 'Material & jobs'],
  ['releases', 'Releases'],
  ['centers', 'Work centers'],
  ['changes', 'Changes'],
  ['review', 'Review & history'],
] as const;

function Board(props: Authenticated & { client: PlannerProps['client'] }) {
  const { active, access, onHelp } = props;
  const state = usePlanning(props);
  const { draft, selected, run, record, update, inspect, panel, browse, discard } = state;
  const { saved, result } = browse;
  const first = selected[0];
  const date = result?.page?.projection.business_date ?? run?.projection.business_date;
  const blockers = run?.projection.blockers ?? [];
  const editor = run && { run, draft, update, inspect };
  return (
    <div className="pp-workspace">
      <PageHeader
        title="Planning"
        icon={CalendarRange}
        subtitle="Production"
        actions={
          <>
            {onHelp && (
              <button type="button" className="settings-button" onClick={onHelp}>
                <CircleHelp size={15} />
                Planning help
              </button>
            )}
            <button
              type="button"
              disabled={!!state.pending}
              className="settings-button"
              onClick={state.refresh}
            >
              <RefreshCw size={14} />
              Refresh
            </button>
            <button
              type="button"
              disabled={!!state.pending}
              className="settings-button"
              onClick={() => state.request('reset')}
            >
              <Plus size={15} />
              New scenario
            </button>
          </>
        }
      />
      <fieldset
        className="pp-layout"
        disabled={!active || !!state.pending}
        aria-busy={!!state.pending}
      >
        <aside className="pp-browser" aria-label="Choose planning inputs">
          <div role="group" aria-label="Scenario source" className="pp-tabs">
            <button type="button" aria-pressed={!saved} onClick={() => browse.showSaved(false)}>
              Demand
            </button>
            <button type="button" aria-pressed={saved} onClick={() => browse.showSaved(true)}>
              Saved scenarios
            </button>
          </div>
          {!result && active && (
            <p role="status" className="pp-notes">
              Loading {saved ? 'saved scenarios' : 'demand'}…
            </p>
          )}
          {result?.error && (
            <p role="alert" className="pp-notes pp-caution">
              {result.error}
            </p>
          )}
          {result?.page && (
            <PlanningSources
              page={result.page}
              find={browse.find}
              search={browse.search}
              choose={state.choose}
              selected={selected}
            />
          )}
          {result?.list && (
            <PlanningSaved
              page={result.list}
              offset={browse.offset}
              go={browse.go}
              open={state.open}
              current={record?.entry.scenario_id}
              withdrawRestricted={
                access.systems?.supervised.includes('planning')
                  ? state.withdrawRestricted
                  : undefined
              }
            />
          )}
        </aside>
        <section className="pp-board" aria-label="Planning scenario">
          <div className="pp-toolbar">
            <div className="pp-row pp-spread">
              <h2>{record?.entry.name ?? 'Compare a production plan'}</h2>
              {date && <small>Planning day {date}</small>}
            </div>
            <p>Private scenario · Live planning, orders and inventory stay unchanged.</p>
            <div role="status" aria-live="polite">
              {state.pending || state.notice}
            </div>
            {state.problem && (
              <p role="alert" className="pp-caution">
                {state.problem}
              </p>
            )}
            {state.committed && (
              <button
                className="pp-link"
                onClick={() => state.committed && state.replace(state.committed)}
              >
                Reopen recorded revision
              </button>
            )}
            {state.stale && (
              <p className="pp-caution">
                Inputs changed. This is an earlier result. Run the comparison again before saving or
                reviewing.
              </p>
            )}
            {state.unconfirmed && (
              <p className="pp-caution">
                The service has no recent successful source check. Verify any dates before review.
              </p>
            )}
            {!!first && (
              <>
                <div className="pp-row">
                  {selected.map((row) => (
                    <button
                      type="button"
                      className="pp-chip"
                      key={row.demand_id}
                      aria-label={'Remove ' + row.reference + ' ' + row.part_number}
                      onClick={() => state.choose(row)}
                    >
                      {demandKind[row.kind]} {row.reference} · {row.part_number} × {row.quantity}{' '}
                      {row.unit} · {row.required_on ?? 'date missing'} <X size={13} />
                    </button>
                  ))}
                </div>
                <div className="pp-fields">
                  <label>
                    Start no earlier than
                    <input
                      type="date"
                      min={date}
                      value={draft.start_on ?? ''}
                      onChange={(e) => update({ ...draft, start_on: e.target.value || null })}
                    />
                  </label>
                  <label>
                    Test required date · {first.reference}
                    <input
                      type="date"
                      value={draft.required_on ?? ''}
                      onChange={(e) => update({ ...draft, required_on: e.target.value || null })}
                    />
                  </label>
                  <button
                    type="button"
                    className="workspace-primary"
                    onClick={state.compare}
                    disabled={!!state.committed || props.source.freshness.offline}
                  >
                    Run comparison
                  </button>
                </div>
                {!run && (
                  <small>
                    Leave dates blank to use the planning day and the original requirement. Select
                    up to 12 demands or one released job.
                  </small>
                )}
              </>
            )}
            {state.dirty && (
              <p role="status" className="pp-caution">
                Edits pending. The dates below are from the last run. Run the comparison to apply
                them.
              </p>
            )}
          </div>
          {!first && (
            <div className="pp-empty">
              <h3>Which order needs a date?</h3>
              <p>
                Choose a demand to see what stock can cover, which parts need buying and when the
                job can finish. Use Work centers to check competing jobs against the same calendar.
              </p>
              <p>
                Captured orders use the sealed Inventory allocation. Selecting a pilot sale includes
                eligible pilot sales in material demand. Released jobs run separately using the
                released component totals.
              </p>
              <button className="pp-link" type="button" onClick={() => browse.showSaved(!saved)}>
                {saved ? 'Find demand' : 'Open a saved scenario'}
              </button>
            </div>
          )}
          {run && editor && (
            <>
              <PlanComparison run={run} inspect={inspect} />
              {!!run.projection.warnings?.length &&
                run.projection.warnings.map((text) => (
                  <p className="pp-notes pp-caution" key={text}>
                    {text}
                  </p>
                ))}
              {!!blockers.length && (
                <details className="pp-notes">
                  <summary className="pp-caution">
                    Review blocked · {blockers.length}{' '}
                    {blockers.length === 1 ? 'reason' : 'reasons'}
                  </summary>
                  {blockers.map((reason) => (
                    <p key={reason}>{describeReason(reason)}</p>
                  ))}
                </details>
              )}
              <div className="pp-tabs" role="group" aria-label="Comparison detail">
                {panels.map(([key, title]) => (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={panel === key}
                    onClick={() => state.setPanel(key)}
                  >
                    {title}
                  </button>
                ))}
              </div>
              <div key={run.preview_id} className="pp-detail">
                {panel === 'materials' && <PlanningMaterials {...editor} focusId={state.focusId} />}
                {panel === 'releases' && <PlanningReleases {...editor} />}
                {panel === 'centers' && <PlanningCenters {...editor} />}
                {panel === 'changes' && <PlanningChanges {...editor} />}
                {panel === 'review' && (
                  <PlanningReview
                    key={record?.entry.scenario_id + ':' + record?.entry.revision}
                    run={run}
                    access={access}
                    record={record}
                    canSave={state.canSave}
                    canDecide={state.canDecide}
                    name={state.name}
                    reason={state.reason}
                    rename={state.rename}
                    explain={state.explain}
                    submit={state.submit}
                    open={state.open}
                    historyOffset={state.historyOffset}
                  />
                )}
              </div>
            </>
          )}
        </section>
      </fieldset>
      {discard && (
        <LookupDialog
          active={active}
          title="Discard unsaved scenario changes?"
          closeLabel="Keep editing"
          onClose={() => state.setDiscard(undefined)}
        >
          <div className="pp-dismiss">
            <p>Saved revisions and bookings will remain available.</p>
            <button type="button" onClick={() => state.setDiscard(undefined)}>
              Keep editing
            </button>
            <button type="button" onClick={() => state.replace(discard)}>
              Discard unsaved changes
            </button>
          </div>
        </LookupDialog>
      )}
    </div>
  );
}

function AuthorizedPlanning(props: Authenticated) {
  const { session, source } = props;
  const { instance_id, actor_sid } = source.context;
  const [locked, setLocked] = useState(false);
  const counts = useReceiptCounts('planning');
  const client = useMemo(
    () =>
      scheduleClient(
        { instance_id, actor_sid },
        () => {
          counts.reset();
          setLocked(true);
          void session.refreshAccess();
        },
        counts,
      ),
    [session, instance_id, actor_sid, counts],
  );
  if (locked)
    return (
      <div className="p-6">
        <p role="alert">Your Planning access changed. Check access before continuing.</p>
        <button
          className="settings-button"
          onClick={() => void session.refreshAccess().then(() => setLocked(false))}
        >
          Check access
        </button>
      </div>
    );
  return <Board {...props} client={client} />;
}

export default function ProductionPlanning(props: Props) {
  const { session } = props;
  const source = useSyncExternalStore(session.subscribe, session.getSource, session.getSource);
  const access = useContext(UserAccessContext);
  if (!source || !access || !canPlan(source, access))
    return (
      <p role="status" className="p-6 text-steel">
        Connect to a service with Planning enabled for your account.
      </p>
    );
  const relevant = ['planning', 'dispatch', 'sales', 'lead-times'];
  const identity = JSON.stringify([
    access.context.instance_id,
    access.context.actor_sid,
    access.role,
    access.systems?.enabled.filter((id) => relevant.includes(id)).sort(),
    access.systems?.supervised.filter((id) => relevant.includes(id)).sort(),
    access.permissions.purchasing,
    access.permissions.approve_purchases,
  ]);
  return <AuthorizedPlanning key={identity} {...props} access={access} source={source} />;
}
