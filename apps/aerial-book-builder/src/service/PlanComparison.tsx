import { formatPurchasingQuantity as count } from './purchasingEvidence';
import {
  reviewExplanation,
  type PartFacts,
  type PartReview,
  type PlanStamp,
  type ReviewPage,
} from './planReview';

type Fact = { [K in keyof PartFacts]: PartFacts[K] extends number ? K : never }[keyof PartFacts];
const facts: [Fact, string][] = [
  ['gap', 'Shortage'],
  ['orders', 'Order demand'],
  ['shelf', 'Shelf demand'],
  ['deficit', 'Inventory deficit'],
  ['eligible_stock', 'Eligible stock'],
  ['applied_stock', 'Stock applied'],
  ['open_purchases', 'Open purchases'],
  ['applied_purchases', 'PO quantity applied'],
  ['after_need', 'After need'],
  ['overdue', 'Overdue'],
  ['unknown_date', 'Date unknown'],
  ['held', 'PO on hold'],
];

function PlanReference({ stamp }: { stamp: PlanStamp }) {
  return (
    <span title={stamp.snapshot_id + ' · ' + stamp.generation_id}>
      {stamp.as_of_date} · Policy {stamp.policy_revision} · Source{' '}
      {stamp.generation_id.slice(0, 10)}
    </span>
  );
}

export function PlanComparison({ part, page }: { part: PartReview; page: ReviewPage }) {
  function amount(row: PartFacts | null, field: Fact) {
    return row ? count(row[field], row.stock_unit) : '—';
  }
  return (
    <section className="plan-comparison" aria-label="Changes since review">
      <h3>Changes since review</h3>
      <div className="planning-summary">
        <p>
          <strong>
            {amount(part.prior, 'gap')} → {amount(part.current, 'gap')} short
          </strong>
        </p>
        <p>{reviewExplanation(part)}</p>
        {part.prior &&
          part.current &&
          part.prior.demand_signature !== part.current.demand_signature && (
            <small>Order lines, quantities or need dates changed.</small>
          )}
        {part.prior &&
          part.current &&
          part.prior.supply_signature !== part.current.supply_signature && (
            <small>Open PO lines, quantities, dates or restrictions changed.</small>
          )}
      </div>
      {page.reviewed && (
        <small>
          Reviewed · <PlanReference stamp={page.reviewed.stamp} />
        </small>
      )}
      <small>
        Current · <PlanReference stamp={page.stamp} />
      </small>
      <table aria-label="Reviewed and current quantities">
        <thead>
          <tr>
            <th scope="col">Measure</th>
            <th scope="col">Reviewed</th>
            <th scope="col">Now</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">First dated order need</th>
            <td>{part.prior?.first_order_need ?? '—'}</td>
            <td>{part.current?.first_order_need ?? '—'}</td>
          </tr>
          <tr>
            <th scope="row">First dated open PO</th>
            <td>{part.prior?.first_open_receipt ?? '—'}</td>
            <td>{part.current?.first_open_receipt ?? '—'}</td>
          </tr>
          {facts.map(([key, label]) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              <td>{amount(part.prior, key)}</td>
              <td>{amount(part.current, key)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <small>
        Applied stock and purchases explain the change. The timing rows show a separate delivery
        risk.
      </small>
    </section>
  );
}
