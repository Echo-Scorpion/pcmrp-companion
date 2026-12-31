import { ChevronRight } from 'lucide-react';
import type {
  LeadBasis,
  LeadDecision,
  LeadEstimate,
  LeadGroup,
  LeadObservation,
  LeadReport,
  LeadSourceLine,
  LeadSourceReport,
} from './generated/types.gen';
import { sameBasis, type ConfiguredLead, type LeadAttempt } from './leadTimeClient';
import { displayDate } from './purchaseProjection';
import { RecoveryHelp } from './guides/PageHelp';

const reasons: Record<NonNullable<LeadObservation['exclusions']>[number], string> = {
  open: 'Still open',
  held: 'Awaiting inspection',
  returned: 'Returned quantity stays closed',
  short: 'Closed short',
  cancelled: 'Order cancelled',
  removed: 'Line removed',
  unverified: 'Posting needs verification',
  missing_start: 'Missing issue or release date',
  invalid_dates: 'Invalid, future or reversed dates',
  unknown_unit: 'Unit or conversion missing',
  invalid_quantity: 'Quantity unknown or invalid',
  changed_terms: 'Quantity, units or destination changed',
  unit_mismatch: 'Stock conversion disagrees',
  invalid_receipts: 'Receipt quantities or references disagree',
  missing_identity: 'Missing part, supplier, destination or reference',
  duplicate: 'Duplicate reference',
};
const sourceReasons: Record<LeadSourceLine['exclusion'], string> = {
  unproven: 'Usability unverified',
  agreement: 'Related order or agreement needs a release check',
  unit: 'Unit missing',
  returned: 'Rejected quantity',
  incomplete: 'Open, short or unverified quantity',
  ambiguous: 'Excluded or ambiguous source line',
  dates: 'Missing or invalid timeline',
};
const policyNames = {
  override: 'Part override',
  pcmrp: 'pc/MRP',
  type_default: 'Part Type default',
  global_default: 'Global default',
};
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const days = (n?: number | null) =>
  n == null ? '—' : number.format(n) + (n === 1 ? ' day' : ' days');
const score = (metric: LeadEstimate) =>
  metric.scored ? metric.on_time + ' of ' + metric.scored : 'Unscored';
const range = (metric: LeadEstimate) =>
  metric.samples
    ? metric.minimum === metric.maximum
      ? days(metric.minimum)
      : metric.minimum + '–' + metric.maximum + ' days'
    : '—';
const dateScore = (value?: boolean | null) =>
  value == null ? 'Unscored' : value ? 'On time' : 'Late';
const outcome = (value?: boolean | null) =>
  value == null ? undefined : value ? 'po-stage-received' : 'po-caution';
const lot = (basis: LeadBasis) =>
  basis.lot + (basis.unit ? ' ' + basis.unit : basis.kind === 'buy' ? ' · unknown unit' : '');
const siteOrRevision = (basis: LeadBasis) =>
  basis.kind === 'buy'
    ? basis.site || 'Destination unknown'
    : basis.revision
      ? 'Rev ' + basis.revision
      : 'Revision unspecified';
const supplier = (group: LeadGroup) =>
  [group.supplier_name, group.basis.supplier_id].filter(Boolean).join(' · ') || 'Supplier unknown';

export function LeadAttemptLabel({ attempt }: { attempt: LeadAttempt }) {
  const { group, action } = attempt;
  const { basis } = group;
  return [
    action === 'publish' ? 'Publication of ' + days(group.estimate.days) : 'Withdrawal',
    basis.part_number,
    basis.kind === 'buy' && supplier(group),
    siteOrRevision(basis),
    lot(basis),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function ReviewsToCheck({
  reviews,
  open,
}: {
  reviews: LeadAttempt[];
  open: (review: LeadAttempt) => void;
}) {
  if (!reviews.length) return null;
  return (
    <details className="lead-intro">
      <summary>
        {reviews.length === 1 ? '1 review to check' : reviews.length + ' reviews to check'}
      </summary>
      <ul>
        {reviews.map((review) => (
          <li key={JSON.stringify(review.group.basis)}>
            <button type="button" className="po-link" onClick={() => open(review)}>
              {review.conflict && 'Review conflict · '}
              <LeadAttemptLabel attempt={review} />
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

function needsReceiptHelp({ basis, estimate }: LeadGroup) {
  return basis.kind === 'buy' && (estimate.samples === 0 || estimate.excluded > 0);
}

export function LeadGroups({
  report,
  filtered,
  open,
}: {
  report: LeadReport;
  filtered: boolean;
  open: (basis: LeadBasis) => void;
}) {
  const buying = report.kind === 'buy';
  if (!report.available)
    return (
      <p role="status">
        Build history is unavailable on this service. No build estimate was calculated.
      </p>
    );
  if (!report.groups.length)
    return (
      <div className="po-empty" role="status">
        <h3>
          {filtered
            ? 'No matching groups'
            : buying
              ? 'No issued purchases yet'
              : 'No released jobs yet'}
        </h3>
        <p>
          {filtered
            ? 'Try a shorter search or clear the filter.'
            : buying
              ? 'Review pc/MRP history for earlier orders. A verified PO or blanket release starts a new observation.'
              : 'Released jobs will appear here. A completed job is needed before a build lead time can be calculated.'}
        </p>
        {buying && <RecoveryHelp topic="trouble-lead-times" />}
      </div>
    );
  return (
    <div className="po-wrap lead-grid" tabIndex={0} role="region" aria-label="Lead time groups">
      <p className="lead-group-hint">
        {buying
          ? 'Choose a part to review its receipts. On time measures full arrival. Suggested days include inspection delays.'
          : 'Choose a part to compare elapsed time, active work and employee labor for each job.'}
      </p>
      {report.groups.some(needsReceiptHelp) && <RecoveryHelp topic="trouble-lead-times" />}
      <table className="po-grid">
        <thead>
          <tr>
            <th scope="col">{buying ? 'Part and supplier' : 'Part and revision'}</th>
            <th scope="col">{buying ? 'Ship to and lot size' : 'Lot size'}</th>
            <th scope="col">Suggested</th>
            <th scope="col">Samples</th>
            <th scope="col">On time</th>
            <th scope="col">Excluded</th>
            <th scope="col">Scenario value</th>
          </tr>
        </thead>
        <tbody>
          {report.groups.map((group) => {
            const { basis, estimate, latest } = group;
            const published = latest?.action === 'publish' ? latest : null;
            const subject = buying ? supplier(group) : siteOrRevision(basis);
            return (
              <tr key={JSON.stringify(basis)}>
                <th scope="row">
                  <button
                    className="po-link"
                    type="button"
                    onClick={() => open(basis)}
                    aria-label={['Review', basis.part_number, subject, basis.site, lot(basis)]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    {basis.part_number || 'Unknown part'}{' '}
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                  <small>{subject}</small>
                </th>
                <td data-label={buying ? 'Ship to and lot size' : 'Lot size'}>
                  {buying && siteOrRevision(basis)}
                  {buying ? <small>{lot(basis)}</small> : lot(basis)}
                </td>
                <td data-label="Suggested">
                  <strong>{days(estimate.days)}</strong>
                  <small>
                    {estimate.samples ? 'Range ' + range(estimate) : 'No eligible sample'}
                  </small>
                </td>
                <td data-label="Samples">
                  {estimate.samples}
                  {estimate.samples > 0 && estimate.samples < 5 && (
                    <small className="po-caution">Small sample</small>
                  )}
                  {!!estimate.flagged && (
                    <small className="po-caution">{estimate.flagged} limited</small>
                  )}
                </td>
                <td data-label="On time">
                  {score(estimate)}
                  <small>{buying ? 'Promise at receipt' : 'Required date'}</small>
                </td>
                <td data-label="Excluded">
                  {estimate.excluded}
                  {estimate.overdue > 0 && (
                    <small className="po-caution">{estimate.overdue} overdue</small>
                  )}
                </td>
                <td data-label="Scenario value">
                  {published ? days(published.days) : '—'}
                  {published && published.evidence !== group.evidence && (
                    <small className="po-caution">
                      {sameBasis(published.basis, basis) ? 'History changed' : 'Another group'}
                    </small>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function LeadSummary({
  group,
  configured,
}: {
  group: LeadGroup;
  configured: ConfiguredLead | null;
}) {
  const { basis, estimate, latest } = group;
  const buying = basis.kind === 'buy';
  const published = latest?.action === 'publish' ? latest : null;
  return (
    <>
      <header className="lead-subject">
        <h2>{basis.part_number || 'Unknown part'}</h2>
        <span>
          {[buying && supplier(group), siteOrRevision(basis), lot(basis)]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </header>
      <dl className="lead-metrics">
        <div>
          <dt>Suggested</dt>
          <dd>
            {days(estimate.days)}
            <small>Weighted, rounded up</small>
          </dd>
        </div>
        <div>
          <dt>Inventory lead</dt>
          <dd>
            {configured ? days(configured.lead_days) : '—'}
            <small>{configured ? policyNames[configured.lead_source] : 'No verified match'}</small>
          </dd>
        </div>
        <div>
          <dt>Scenario value</dt>
          <dd>
            {published ? days(published.days) : '—'}
            <small>{published ? 'Review ' + published.revision : 'Unpublished'}</small>
          </dd>
        </div>
        <div>
          <dt>Completed samples</dt>
          <dd>
            {estimate.samples}
            <small>Range {range(estimate)}</small>
          </dd>
        </div>
        <div>
          <dt>On time</dt>
          <dd>
            {score(estimate)}
            <small>{buying ? 'Promise at receipt' : 'Required date'}</small>
          </dd>
        </div>
        <div>
          <dt>Excluded</dt>
          <dd>
            {estimate.excluded}
            <small>{estimate.overdue} overdue</small>
          </dd>
        </div>
      </dl>
      {estimate.samples === 0 ? (
        <p role="status">
          {buying
            ? 'No complete, usable receipt in this group. Check the exclusions below.'
            : 'No completed build sample yet. Open jobs stay visible until completion.'}
        </p>
      ) : (
        <div className="lead-method">
          <p>
            {displayDate(estimate.oldest)} – {displayDate(estimate.newest)} · Mean{' '}
            {days(estimate.mean)} · Median {days(estimate.median)} · Raw weighted{' '}
            {days(estimate.raw_weighted)} · After limits <strong>{days(estimate.weighted)}</strong>
          </p>
          {estimate.samples < 5 ? (
            <p className="po-caution">
              Small sample. Fewer than five completions can give an unstable estimate. No outlier
              limits applied.
            </p>
          ) : (
            <p>
              Outlier limits {estimate.lower}–{estimate.upper} days. {estimate.flagged} of{' '}
              {estimate.samples} values limited for the estimate. Original times remain below.
            </p>
          )}
        </div>
      )}
      {needsReceiptHelp(group) && <RecoveryHelp topic="trouble-lead-times" />}
      {published && published.evidence !== group.evidence && (
        <p className="po-caution">
          {sameBasis(published.basis, basis)
            ? 'Evidence changed after publication. The earlier scenario value remains in effect until reviewed.'
            : 'The current scenario value comes from another group. ' +
              siteOrRevision(published.basis) +
              ' · ' +
              lot(published.basis) +
              '.'}
        </p>
      )}
    </>
  );
}

function Contribution({ row }: { row: LeadObservation }) {
  if (row.exclusions?.length)
    return (
      <td data-label="Estimate input" className="lead-reason">
        <strong className="po-caution">{row.overdue ? 'Overdue · excluded' : 'Excluded'}</strong>
        {row.exclusions.map((code) => (
          <small key={code}>{reasons[code]}</small>
        ))}
      </td>
    );
  const limited = row.used_days !== row.full_days;
  return (
    <td data-label="Estimate input">
      <strong>
        {days(row.used_days)} × {row.weight}
      </strong>
      <small className={limited ? 'po-caution' : undefined}>
        {limited ? 'Limited from ' + days(row.full_days) : 'Actual × weight'}
      </small>
    </td>
  );
}

function PurchaseEvidence({ row }: { row: LeadObservation }) {
  return (
    <tr>
      <th scope="row">
        PO {row.reference}
        {row.source === 'release' && <small>Blanket #{row.agreement_id}</small>}
        <small>Opened {displayDate(row.opened)}</small>
        <small>Approved {displayDate(row.approved)}</small>
      </th>
      <td data-label="Start">
        {displayDate(row.start)}
        <small>{row.source === 'release' ? 'Individual release' : 'PO issued'}</small>
        <small>Requested {displayDate(row.requested)}</small>
      </td>
      <td data-label="Stock quantity">
        {row.quantity ?? '—'} ordered
        <small>
          {row.purchase_quantity ?? '—'} {row.purchase_unit} × {row.units_per_purchase ?? '—'}
        </small>
        <small>
          {row.arrived ?? '—'} received · {row.corrected ?? '—'} corrected
        </small>
        <small>
          {row.usable ?? '—'} usable · {row.held ?? '—'} held
        </small>
        <small>
          {row.returned ?? '—'} returned · {row.outstanding ?? '—'} due
        </small>
        {row.short != null && row.short !== '0' && <small>{row.short} short of target</small>}
      </td>
      <td data-label="Full arrival">
        {days(row.arrival_days)}
        <small>Full {displayDate(row.full_arrival)}</small>
        <small>First arrival in {days(row.first_arrival_days)}</small>
        <small>{displayDate(row.first_arrival)}</small>
        {row.opened_to_receipt_days != null && (
          <small>{days(row.opened_to_receipt_days)} from opening</small>
        )}
      </td>
      <td data-label="Full usable">
        <strong>{days(row.full_days)}</strong>
        <small>Full {displayDate(row.full_usable)}</small>
        <small>First usable in {days(row.first_days)}</small>
        <small>{displayDate(row.first_available)}</small>
        {row.clearance_days != null && <small>{days(row.clearance_days)} after full arrival</small>}
      </td>
      <td data-label="Arrival vs promise">
        <strong>{dateScore(row.on_time)}</strong>
        <small className={outcome(row.on_time)}>
          {row.full_arrival ? 'At full receipt' : 'Current promise'} {displayDate(row.promised)}
        </small>
        <small>First {displayDate(row.first_promised)}</small>
        <small className={outcome(row.first_on_time)}>{dateScore(row.first_on_time)}</small>
      </td>
      <Contribution row={row} />
    </tr>
  );
}

const utc = (value?: string | null) =>
  value ? new Date(value).toISOString().slice(0, 16).replace('T', ' ') : '—';

const centralClock = new Intl.DateTimeFormat(undefined, {
  timeZone: 'America/Chicago',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

function plantTime(date?: string | null, instant?: string | null) {
  if (!instant) return '—';
  return (
    <time dateTime={instant} title={utc(instant) + ' UTC'}>
      {displayDate(date)}
      <small>{centralClock.format(new Date(instant))}</small>
    </time>
  );
}

function duration(hours: number) {
  if (hours > 0 && hours < 1 / 60) {
    const seconds = Math.round(hours * 3600);
    if (!seconds) return 'Under 1 second';
    return seconds + (seconds === 1 ? ' second' : ' seconds');
  }
  return number.format(hours) + (hours === 1 ? ' hour' : ' hours');
}

function BuildEvidence({ row }: { row: LeadObservation }) {
  return (
    <tr>
      <th scope="row">{row.reference || 'Unknown job'}</th>
      <td data-label="Quantity">{row.quantity ?? '—'}</td>
      <td data-label="Released CT">{plantTime(row.start, row.released_at)}</td>
      <td data-label="Completed CT">{plantTime(row.full_usable, row.completed_at)}</td>
      <td data-label="Elapsed">
        {days(row.full_days)}
        <small>
          {row.elapsed_hours == null
            ? 'Elapsed time unavailable'
            : duration(row.elapsed_hours) + ' elapsed'}
        </small>
        <small>
          {row.active_hours == null
            ? 'Active time unavailable'
            : duration(row.active_hours) + ' active'}
        </small>
        <small>
          {row.labor_hours == null
            ? 'Employee labor unavailable'
            : 'Employee labor · ' + duration(row.labor_hours)}
        </small>
        {!row.completed_at && row.elapsed_hours != null && <small>At last update</small>}
      </td>
      <td data-label="Required">
        {displayDate(row.requested)}
        <small className={outcome(row.on_time)}>{dateScore(row.on_time)}</small>
      </td>
      <Contribution row={row} />
    </tr>
  );
}

export function LeadRows({ report }: { report: LeadReport }) {
  const buying = report.kind === 'buy';
  const labels = buying
    ? [
        'Order',
        'Start',
        'Stock quantity',
        'Full arrival',
        'Full usable',
        'Arrival vs promise',
        'Estimate input',
      ]
    : ['Job', 'Quantity', 'Released CT', 'Completed CT', 'Elapsed', 'Required', 'Estimate input'];
  return (
    <div className="po-wrap lead-grid" tabIndex={0} role="region" aria-label="Lead time history">
      <table className="po-grid">
        <thead>
          <tr>
            {labels.map((label) => (
              <th scope="col" key={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.observations.map((row, i) =>
            buying ? (
              <PurchaseEvidence row={row} key={row.order_id + '-' + i} />
            ) : (
              <BuildEvidence row={row} key={row.reference + '-' + i} />
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}

export function SourceHistory({ history }: { history: LeadSourceReport }) {
  if (!history.captured)
    return <p role="status">Purchase history was not captured in this snapshot.</p>;
  if (!history.lines.length) return <p role="status">No matching pc/MRP lines.</p>;
  return (
    <div className="po-wrap lead-grid" tabIndex={0} role="region" aria-label="pc/MRP source lines">
      {history.lines.some((line) => line.exclusion === 'unproven') && (
        <p className="lead-intro">
          <strong>Why are received orders excluded?</strong> A last receipt date shows when the
          shipment arrived. Even if every unit arrived, the snapshot cannot tell us when the stock
          was ready to use or whether it needed inspection. For verified issue-to-availability
          times, see Purchased parts.
        </p>
      )}
      <table className="po-grid">
        <thead>
          <tr>
            <th scope="col">PO and item</th>
            <th scope="col">Part and supplier</th>
            <th scope="col">PO date</th>
            <th scope="col">Last receipt</th>
            <th scope="col">Ordered / received</th>
            <th scope="col">Due date</th>
            <th scope="col">Why excluded</th>
          </tr>
        </thead>
        <tbody>
          {history.lines.map((line, index) => (
            <tr key={[line.po_number, line.item_number, index].join('-')}>
              <th scope="row">
                {line.po_number || '—'} · {line.item_number || '—'}
              </th>
              <td data-label="Part and supplier">
                {line.part_number || '—'}
                <small>
                  {[line.supplier_name, line.supplier_id].filter(Boolean).join(' · ') || '—'}
                </small>
              </td>
              <td data-label="PO date">{displayDate(line.order_date)}</td>
              <td data-label="Last receipt">
                {displayDate(line.last_receipt)}
                <small>{days(line.elapsed_days)}</small>
              </td>
              <td data-label="Ordered / received">
                {line.ordered ?? '—'} / {line.received ?? '—'} {line.unit}
                <small>Stock unit {line.stock_unit || '—'}</small>
                {line.rejected != null && <small>{line.rejected} rejected</small>}
              </td>
              <td data-label="Due date">
                {displayDate(line.due_date)}
                <small>{line.outcome.replaceAll('_', ' ')}</small>
              </td>
              <td data-label="Why excluded" className="lead-reason">
                {sourceReasons[line.exclusion]}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReviewHistory({ reviews }: { reviews: LeadDecision[] }) {
  if (!reviews.length) return null;
  return (
    <details className="lead-audit">
      <summary>Review history · latest {reviews.length}</summary>
      <ol>
        {reviews.map((item) => (
          <li key={item.revision}>
            <strong>
              {item.action === 'publish'
                ? 'Published ' + days(item.days)
                : 'Withdrew scenario value'}
            </strong>
            {' · '}
            {item.reviewer} · {utc(item.changed_at)} UTC
            <small>
              Review {item.revision} · {siteOrRevision(item.basis)} · {lot(item.basis)} ·{' '}
              {item.estimate.samples} samples · {item.estimate.excluded} excluded
            </small>
            <p>{item.reason}</p>
          </li>
        ))}
      </ol>
    </details>
  );
}
