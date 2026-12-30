import { useContext, useState } from 'react';
import type { Authority } from './bomWorkflowShared';
import type {
  BomAnalysisQuery,
  MaterialChange,
  MaterialCostChange,
  MaterialEstimate,
  PackEstimate,
} from './generated/types.gen';
import {
  choiceKey,
  materialCostTotals,
  offerIdentity,
  selectedOffer,
  type Choices,
} from './bomMaterialCosts';
import { UserAccessContext } from './userAccess';
import { formatPurchasingQuantity as quantity, supplySource } from './purchasingEvidence';
import { useBomReviewRead } from './useBomReviewRead';
import './bomExposure.css';

type Props = { authority: Authority; input: string; materials: MaterialChange[] };

export default function BomMaterialEstimate(props: Props) {
  const [open, setOpen] = useState(false);
  const access = useContext(UserAccessContext);
  return (
    <details className="bor-review-block" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Supplier packs, cost and first affected need</summary>
      {open &&
        (props.materials.length > 500 ? (
          <p>Review a smaller change. The estimate supports up to 500 affected parts.</p>
        ) : (
          <LoadPrices
            key={JSON.stringify([access?.context, access?.permissions.purchasing])}
            {...props}
          />
        ))}
    </details>
  );
}

function LoadPrices({ authority, input, materials }: Props) {
  const { data, error, loading, refresh } = useBomReviewRead(authority, {
    action: 'material_estimate',
    analysis: JSON.parse(input) as BomAnalysisQuery,
    expected: materials,
  });
  return (
    <section className="be-review" aria-label="Supplier pack review">
      <p>
        Uses all affected purchased parts and each scenario’s net shortage. The As of date is the
        assumed order date. Eligibility requires the same requested quantity and stock unit, a
        recorded reply and a valid-through date.
      </p>
      <div className="be-actions">
        <button type="button" className="settings-button" disabled={loading} onClick={refresh}>
          Refresh estimate
        </button>
      </div>
      {loading && <p role="status">Checking affected sales lines and quote terms…</p>}
      {error && <p role="alert">{error}</p>}
      {data && <Estimate data={data} />}
    </section>
  );
}

function Estimate({ data }: { data: MaterialEstimate }) {
  const [choices, setChoices] = useState<Choices>({});
  const totals = materialCostTotals(data, choices);
  return (
    <>
      {data.warnings.map((text) => (
        <p key={text} role="alert">
          {text}
        </p>
      ))}
      {totals.issue ? (
        <p role="status">{totals.issue}</p>
      ) : (
        <div className="be-metrics" aria-live="polite">
          <div>
            Current materials
            <strong>
              {totals.currency} {totals.before}
            </strong>
          </div>
          <div>
            Proposed materials
            <strong>
              {totals.currency} {totals.after}
            </strong>
          </div>
          <div>
            Purchase change
            <strong>
              {totals.currency} {totals.delta}
            </strong>
          </div>
        </div>
      )}
      <p>
        Quoted materials after discounts. Freight, lot charges, tax and in-house work are excluded.
        Arrival estimates use calendar days from {data.as_of}. Check the supplier’s promise and any
        transport time before scheduling.
      </p>
      {data.rows.map((row) => (
        <section
          className="be-item"
          key={row.part_number}
          aria-label={'Supplier evidence for ' + row.part_number}
        >
          <h4>
            {row.part_number} · First affected sales need {row.first_need || 'unconfirmed'}
          </h4>
          <div className="be-costs">
            {(['before', 'after'] as const).map((side) => (
              <Cost
                key={side}
                row={row}
                side={side}
                choices={choices}
                onChoose={(key, selection) => setChoices({ ...choices, [key]: selection })}
              />
            ))}
          </div>
          <DemandEvidence row={row} />
        </section>
      ))}
    </>
  );
}

function Cost({
  row,
  side,
  choices,
  onChoose,
}: {
  row: MaterialCostChange;
  side: 'before' | 'after';
  choices: Choices;
  onChoose: (key: string, value: string) => void;
}) {
  const position = row[side];
  const key = choiceKey(row.part_number, side);
  const offer = selectedOffer(position, key, choices);
  const title = side === 'before' ? 'Current' : 'Proposed';
  return (
    <div>
      <h5>
        {title} · {quantity(position.quantity, row.unit)} to buy
      </h5>
      {position.offers.length > 1 && (
        <label>
          {title} quote for {row.part_number}
          <select value={choices[key] ?? ''} onChange={(e) => onChoose(key, e.target.value)}>
            <option value="">Choose a comparable quote</option>
            {position.offers.map((o) => (
              <option key={offerIdentity(o)} value={offerIdentity(o)}>
                {o.supplier_name} · RFQ {o.request_id} · {o.currency} {o.total} ·{' '}
                {o.estimated_date || 'arrival unknown'}
              </option>
            ))}
          </select>
        </label>
      )}
      {offer && <Offer offer={offer} unit={row.unit} />}
      {position.reasons.length > 0 && (
        <details open={!position.offers.length}>
          <summary>Missing or excluded prices</summary>
          {position.reasons.map((reason) => (
            <p key={reason}>{reason}</p>
          ))}
        </details>
      )}
    </div>
  );
}

function Offer({ offer: o, unit }: { offer: PackEstimate; unit: string }) {
  const label = o.basis === 'pack' ? 'pack' : 'unit';
  return (
    <>
      <p>
        <strong>{o.supplier_name}</strong> · RFQ {o.request_id} · reply {o.revision}
      </p>
      <p>
        Recorded {o.recorded_date} · valid through {o.valid_until}
      </p>
      <p>
        {o.currency} {o.price} per {label}
        {o.basis === 'pack' ? ' of ' + o.units_per_pack + ' ' + unit : ''}
        {o.minimum_units ? ' · minimum ' + o.minimum_units + ' ' + label + '(s)' : ''}
        {o.discount_percent ? ' · discount ' + o.discount_percent + '%' : ''}
      </p>
      <p>
        {o.order_units} {label}
        {o.order_units === '1' ? '' : 's'} · {o.stock_quantity} {unit} ·{' '}
        <strong>
          {o.extra} {unit} extra
        </strong>
      </p>
      <p>
        Material subtotal{' '}
        <strong>
          {o.currency} {o.total}
        </strong>
      </p>
      {o.estimated_date ? (
        <p>
          Estimated arrival {o.estimated_date} ({o.lead_days} days)
          <strong>
            {o.days_late == null
              ? ' · timing unconfirmed'
              : o.days_late === 0
                ? ' · on the need date'
                : ' · ' +
                  Math.abs(o.days_late) +
                  (Math.abs(o.days_late) === 1 ? ' day' : ' days') +
                  (o.days_late > 0 ? ' after need' : ' before need')}
          </strong>
        </p>
      ) : (
        <p>Arrival unknown. Confirm lead time with the supplier.</p>
      )}
    </>
  );
}

function DemandEvidence({ row }: { row: MaterialCostChange }) {
  return (
    <details>
      <summary>
        Changed demand ({row.demand.length}) and existing purchase lines ({row.purchases.length})
      </summary>
      {row.demand.map((r) => (
        <p key={r.reference}>
          {r.parent} · {r.sales_order ? 'SO ' + r.sales_order : r.kind.replaceAll('_', ' ')}
          {' · '}
          {r.reference} · change {quantity(r.quantity, row.unit)} · need {r.need_by || 'unknown'}
        </p>
      ))}
      {!!row.purchases.length && (
        <p>Existing lines may serve other demand. Check allocations in Purchasing.</p>
      )}
      {row.purchases.map((r) => (
        <p key={r.supply_id}>
          {supplySource({
            kind: 'purchase_line',
            supply_id: r.supply_id,
            part_number: row.part_number,
          })}{' '}
          · {quantity(r.open_quantity, row.unit)}
          {' · '}
          {r.held ? 'held' : r.status} · expected {r.available_date || 'unknown'}
          {row.first_need && r.available_date && r.available_date > row.first_need
            ? ' · after first need'
            : ''}
        </p>
      ))}
    </details>
  );
}
