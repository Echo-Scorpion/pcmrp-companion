import { Search, ChevronLeft, ChevronRight, Check } from 'lucide-react';
import { useState } from 'react';
import type {
  InputStatus,
  RestrictedBooking,
  ScheduleDemand,
  ScheduleSearch,
  ScheduleSourcePage,
  ScheduleListResult,
  SourceCheck,
} from './generated/types.gen';
import { demandKind, demandName, describeReason, planStatus, verified } from './planningDraft';

export function PlanningPager({
  offset,
  more,
  go,
}: {
  offset: number;
  more: boolean;
  go: (offset: number) => void;
}) {
  if (!offset && !more) return null;
  return (
    <div className="pp-row pp-page">
      <button
        type="button"
        className="settings-button"
        disabled={!offset}
        onClick={() => go(offset - 40)}
      >
        <ChevronLeft size={14} />
        Previous
      </button>
      <span>Page {offset / 40 + 1}</span>
      <button
        type="button"
        className="settings-button"
        disabled={!more}
        onClick={() => go(offset + 40)}
      >
        Next
        <ChevronRight size={14} />
      </button>
    </div>
  );
}

export function PlanningInputStatus({
  inputs,
  check,
}: {
  inputs: InputStatus;
  check: SourceCheck;
}) {
  return (
    <div className="pp-notes">
      <div className={verified(check) ? undefined : 'pp-caution'}>
        Source check · {describeReason(check.outcome)}
        {check.overdue ? ' (overdue)' : ''}
      </div>
      <small>
        Last successful check{' '}
        {check.last_success_at ? (
          <time dateTime={check.last_success_at} title={check.last_success_at}>
            {new Date(check.last_success_at).toLocaleString()}
          </time>
        ) : (
          'unknown'
        )}
      </small>
      <dl className="pp-links">
        <dt>Pilot sales</dt>
        <dd>{describeReason(inputs.sales_state ?? 'unverified')}</dd>
        <dt>Released jobs</dt>
        <dd>{describeReason(inputs.jobs_state ?? 'unverified')}</dd>
        <dt>Approved leads</dt>
        <dd>{describeReason(inputs.leads_state ?? 'unverified')}</dd>
        <dt>Receipt proposals</dt>
        <dd>{inputs.purchasing ? 'available' : 'restricted'}</dd>
      </dl>
    </div>
  );
}

type SourceProps = {
  page: ScheduleSourcePage;
  find: ScheduleSearch;
  search: (find: ScheduleSearch) => void;
  choose: (source: ScheduleDemand) => void;
  selected: ScheduleDemand[];
};
export function PlanningSources({ page, find, search, choose, selected }: SourceProps) {
  const { total, sources, warnings } = page.projection;
  const offset = find.offset ?? 0;
  return (
    <>
      <form
        className="pp-search"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          search({
            search: String(data.get('search') ?? '').trim(),
            kind: data.get('kind') as ScheduleSearch['kind'],
            offset: 0,
          });
        }}
      >
        <label>
          Order, job or part
          <input type="search" name="search" defaultValue={find.search} maxLength={256} />
        </label>
        <div className="pp-row">
          <select name="kind" aria-label="Demand type" defaultValue={find.kind ?? 'all'}>
            <option value="all">All demand</option>
            {Object.entries(demandKind).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
          <button className="settings-button">
            <Search size={14} />
            Find
          </button>
        </div>
        <small role="status">
          {total
            ? offset + 1 + '–' + (offset + sources.length) + ' of ' + total
            : 'No matching demand'}
        </small>
      </form>
      <PlanningInputStatus inputs={page.inputs} check={page.check} />
      {warnings?.map((warning) => (
        <p key={warning} className="pp-notes">
          {warning}
        </p>
      ))}
      {selected.some((s) => s.kind === 'job') && (
        <p className="pp-notes">Remove this job to compare other demand.</p>
      )}
      <div role="group" aria-label="Matching demand">
        {sources.map((row) => {
          const chosen = selected.some((item) => item.demand_id === row.demand_id);
          const alone = selected.length > 0 && (row.kind === 'job' || selected[0].kind === 'job');
          const invalid = !!row.issue && row.issue !== 'backlog_aerial';
          return (
            <button
              type="button"
              className="pp-source"
              key={row.demand_id}
              aria-pressed={chosen}
              disabled={!chosen && (selected.length >= 12 || alone || invalid)}
              onClick={() => choose(row)}
            >
              <span className="pp-row pp-spread">
                <strong>{row.part_number}</strong>
                {chosen && <Check size={15} aria-label="Selected" />}
                <span>
                  {row.quantity} {row.unit ?? 'unit unknown'}
                </span>
              </span>
              <span>
                {demandName(row)}
                {row.revision ? ' · Rev ' + row.revision : ''}
              </span>
              <small>
                {row.required_on ? 'Due ' + row.required_on : 'Required date missing'}
                {row.released_at && ' · Released ' + row.released_at}
              </small>
              {row.issue && <small className="pp-caution">{describeReason(row.issue)}</small>}
              {alone && !chosen && <small>Plan a released job separately</small>}
            </button>
          );
        })}
      </div>
      <PlanningPager
        offset={offset}
        more={offset + sources.length < total}
        go={(next) => search({ ...find, offset: next })}
      />
    </>
  );
}

type SavedProps = {
  page: ScheduleListResult;
  offset: number;
  go: (offset: number) => void;
  open: (id: string) => void;
  current?: string;
  withdrawRestricted?: (booking: RestrictedBooking, reason: string) => void;
};

function BookingRelease({
  booking,
  withdraw,
}: {
  booking: RestrictedBooking;
  withdraw: NonNullable<SavedProps['withdrawRestricted']>;
}) {
  const [reason, setReason] = useState('');
  const [confirmed, confirm] = useState(false);
  return (
    <details className="pp-notes">
      <summary>Restricted booking · {booking.scenario_id.slice(0, 8)}</summary>
      <form
        className="pp-release"
        onSubmit={(event) => {
          event.preventDefault();
          if (confirmed && reason.trim()) withdraw(booking, reason.trim());
        }}
      >
        <small>
          Planning reference {booking.scenario_id} · Revision {booking.revision}
        </small>
        <p>
          Linked details are unavailable. Verify this reference before releasing the reserved work
          center days. The order and job stay unchanged.
        </p>
        <label>
          Withdrawal reason
          <input
            required
            maxLength={512}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        <label className="pp-check">
          <input
            type="checkbox"
            required
            checked={confirmed}
            onChange={(event) => confirm(event.target.checked)}
          />
          I verified this booking reference
        </label>
        <button type="submit" className="settings-button" disabled={!confirmed || !reason.trim()}>
          Withdraw booking
        </button>
      </form>
    </details>
  );
}

export function PlanningSaved({ page, offset, go, open, current, withdrawRestricted }: SavedProps) {
  const restricted = page.restricted ?? [];
  return (
    <>
      {withdrawRestricted &&
        restricted.map((booking) => (
          <BookingRelease
            key={booking.scenario_id + ':' + booking.revision}
            booking={booking}
            withdraw={withdrawRestricted}
          />
        ))}
      {page.entries.length === 0 && !(withdrawRestricted && restricted.length) && (
        <p className="pp-notes">
          No saved scenarios here. Run a comparison and save it in Review &amp; history.
        </p>
      )}
      {page.entries.map((row) => (
        <button
          type="button"
          key={row.scenario_id}
          className="pp-source"
          onClick={() => open(row.scenario_id)}
          aria-current={current === row.scenario_id}
        >
          <strong>{row.name}</strong>
          <span>
            {planStatus[row.action]} · Revision {row.revision}
          </span>
          <small>{new Date(row.recorded_at).toLocaleString()}</small>
        </button>
      ))}
      <PlanningPager offset={offset} more={page.more} go={go} />
    </>
  );
}
