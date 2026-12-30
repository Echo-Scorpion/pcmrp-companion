import { useContext, useState } from 'react';
import { compileSearch } from '../lib/search';
import type { Authority } from './bomWorkflowShared';
import type { BomAnalysis, SupplyExposure, UsedByParent } from './generated/types.gen';
import { OrderNavigation } from './purchaseNavigation';
import { formatPurchasingQuantity as format, supplySource } from './purchasingEvidence';
import { useBomReviewRead } from './useBomReviewRead';
import './bomExposure.css';

type Props = { authority: Authority; data: BomAnalysis; fingerprint: string; drafts: boolean };

export default function BomSupplyExposure(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details className="bor-review-block" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Open purchase balance at risk</summary>
      {open &&
        (props.drafts ? (
          <p>Clear the child Preliminary option to review purchases against the captured BOMs.</p>
        ) : (
          <ExposureChoices {...props} />
        ))}
    </details>
  );
}

function ExposureChoices({ authority, data, fingerprint }: Props) {
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState(new Set<UsedByParent>());
  const [omit, setOmit] = useState<UsedByParent[]>();
  const test = compileSearch(filter);
  const {
    data: review,
    error,
    loading,
    refresh,
  } = useBomReviewRead(
    authority,
    omit
      ? {
          action: 'supply_exposure',
          part_number: data.parent_part_number,
          as_of: data.as_of,
          source_fingerprint: fingerprint,
          omit,
        }
      : null,
  );
  const parents = data.parents ?? [];
  return (
    <section className="be-review" aria-label="Purchase balance review">
      <p>
        Test removing direct uses of {data.parent_part_number} from the captured BOMs on{' '}
        {data.as_of}. Each selected line is omitted wherever its parent is built. All other demand
        and supply stay in the plan.
      </p>
      {!!parents.length && (
        <>
          {parents.length > 8 && (
            <label>
              Find direct uses
              <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </label>
          )}
          <fieldset>
            <legend>Omit in this preview ({selected.size} selected)</legend>
            <div className="be-choices">
              {parents.map(
                (row, i) =>
                  test(row.part_number, row.item_number, row.reference) && (
                    <label key={row.part_number + ':' + row.line_id}>
                      <input
                        type="checkbox"
                        checked={selected.has(row)}
                        onChange={(e) => {
                          const next = new Set(selected);
                          if (e.target.checked) next.add(row);
                          else next.delete(row);
                          setSelected(next);
                          setOmit(undefined);
                        }}
                      />
                      <span>
                        {i + 1}. <strong>{row.part_number}</strong> · item{' '}
                        {row.item_number || 'unspecified'} · {format(row.quantity, row.unit)}
                        {row.reference ? ' · ' + row.reference : ''}
                      </span>
                    </label>
                  ),
              )}
            </div>
          </fieldset>
        </>
      )}
      {selected.size > 1000 && <p role="alert">Choose no more than 1,000 direct uses.</p>}
      <div className="be-actions">
        <button
          type="button"
          className="settings-button"
          disabled={loading || selected.size > 1000}
          onClick={() => (omit ? refresh() : setOmit([...selected]))}
        >
          {omit ? 'Refresh exposure' : 'Calculate exposure'}
        </button>
        {!!selected.size && (
          <button
            type="button"
            className="settings-button"
            onClick={() => {
              setSelected(new Set());
              setOmit(undefined);
            }}
          >
            Clear selections
          </button>
        )}
      </div>
      {loading && <p role="status">Checking open purchases and competing demand…</p>}
      {error && <p role="alert">{error}</p>}
      {review && <Balance review={review} />}
    </section>
  );
}

function Balance({ review: r }: { review: SupplyExposure }) {
  const navigate = useContext(OrderNavigation);
  const quantity = (n: number) => format(n, r.unit || 'unit unknown');
  return (
    <>
      <div className="be-metrics">
        <div>
          Open purchase lines<strong>{quantity(r.open_quantity)}</strong>
        </div>
        <div>
          Demand including stock targets
          <strong>
            {quantity(r.before_demand)} → {quantity(r.after_demand)}
          </strong>
        </div>
        <div>
          Possible unused balance
          <strong>
            {quantity(r.possible_before)} → {quantity(r.possible_after)}
          </strong>
        </div>
      </div>
      <p>
        Possible unused balance is the eligible, unreserved remainder after planning allocates
        supply. A planning allocation does not commit a purchase to a build. Check with the buyer
        before changing any order.
      </p>
      {r.aggregate_mismatch && (
        <p role="alert">
          Open lines differ from the pc/MRP on-order total. Only identifiable open lines are shown.
          Review the difference before relying on the balance.
        </p>
      )}
      {r.purchases.length > 0 && (
        <div role="region" tabIndex={0} className="ea-grid-scroll" aria-label="Purchase evidence">
          <table className="ea-data-grid" aria-label="Open purchase lines after omissions">
            <thead>
              <tr>
                <th scope="col">Purchase line</th>
                <th scope="col">Status</th>
                <th scope="col">Expected</th>
                <th scope="col">Open</th>
                <th scope="col">Possible unused</th>
                <th scope="col">Explicit reservation</th>
              </tr>
            </thead>
            <tbody>
              {r.purchases.map((row) => (
                <tr key={row.supply_id}>
                  <th scope="row">
                    {supplySource({
                      supply_id: row.supply_id,
                      part_number: r.part_number,
                      kind: 'purchase_line',
                    })}
                  </th>
                  <td>{row.held ? 'Held' : row.status}</td>
                  <td>{row.available_date || 'Unknown'}</td>
                  <td>{quantity(row.open_quantity)}</td>
                  <td>{row.counted ? quantity(row.remaining) : 'Excluded'}</td>
                  <td>{row.peg || 'None recorded'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {r.demand.length ? (
        <div role="region" tabIndex={0} className="ea-grid-scroll" aria-label="Competing demand">
          <table className="ea-data-grid" aria-label="Remaining demand after omissions">
            <thead>
              <tr>
                <th scope="col">Demand source</th>
                <th scope="col">Top assembly or part</th>
                <th scope="col">Need by</th>
                <th scope="col">Demand</th>
              </tr>
            </thead>
            <tbody>
              {r.demand.map((row) => (
                <tr key={row.reference}>
                  <th scope="row">
                    {row.sales_order ? 'SO ' + row.sales_order : row.kind.replaceAll('_', ' ')}
                    <small>{row.reference}</small>
                  </th>
                  <td>{row.parent}</td>
                  <td>{row.need_by || 'Unknown'}</td>
                  <td>{quantity(row.quantity)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>No demand remains in this preview.</p>
      )}
      {navigate && (
        <div className="be-actions">
          <button
            type="button"
            className="settings-button"
            onClick={() => navigate({ mrpPart: r.part_number })}
          >
            Open current MRP for {r.part_number}
          </button>
          <button
            type="button"
            className="settings-button"
            onClick={() => navigate({ partNumber: r.part_number })}
          >
            Find purchase orders for {r.part_number}
          </button>
        </div>
      )}
    </>
  );
}
