import { Fragment, useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, ChevronRight, Search } from 'lucide-react';
import { compileSearch } from '../lib/search';
import type { BomAnalysis, MaterialChange, MaterialPosition } from './generated/types.gen';
import { PartNumberLink } from './PartNumberLink';
import PartTypeBadge from './PartTypeBadge';
import { formatPurchasingQuantity as quantity } from './purchasingEvidence';
import './materialImpact.css';

const directions = [
  ['all', 'All changes'],
  ['more', 'Shortage increased'],
  ['less', 'Shortage decreased'],
  ['other', 'Other changes'],
] as const;
type Direction = (typeof directions)[number][0];

function direction({ before, after }: MaterialChange): Direction {
  if (after.to_make > before.to_make) return 'more';
  return after.to_make < before.to_make ? 'less' : 'other';
}

const breakdown: [keyof MaterialPosition, string][] = [
  ['order_demand', 'Open order demand'],
  ['shelf_demand', 'Shelf replenishment'],
  ['planning_eligible_on_hand', 'Eligible stock'],
  ['open_purchase_supply', 'Open purchase orders'],
  ['to_make', 'Net shortage'],
  ['recommendation', 'Recommended action'],
];

function positionValue(position: MaterialPosition, key: keyof MaterialPosition, unit: string) {
  const value = position[key];
  return typeof value === 'number' ? quantity(value, unit) : value || '—';
}

export function MaterialImpactPanel({
  data,
  branchSpecific,
  hasEdits,
}: {
  data: BomAnalysis;
  branchSpecific: boolean;
  hasEdits: boolean;
}) {
  const [filter, setFilter] = useState<Direction>('all');
  const [text, setText] = useState('');
  const [expanded, setExpanded] = useState('');
  const changes = data.materials ?? [];
  const counts = { all: changes.length, more: 0, less: 0, other: 0 };
  changes.forEach((change) => {
    counts[direction(change)]++;
  });
  const selected = counts[filter] ? filter : 'all';
  const matches = compileSearch(text);
  const visible = changes.filter(
    (row) =>
      (selected === 'all' || direction(row) === selected) &&
      matches(
        row.part_number,
        row.description ?? '',
        row.category ?? '',
        row.after.recommendation ?? '',
        row.after.method,
      ),
  );
  return (
    <section className="material-impact" aria-label="Material requirements comparison">
      {branchSpecific && (
        <p className="mi-note">
          MRP uses one BOM per part number. To plan a variation for one aerial, give that branch its
          own part number.
        </p>
      )}
      {changes.length === 0 ? (
        <div className="mi-empty">
          <CheckCircle2 size={22} aria-hidden />
          <div>
            <h4>No change to current material requirements.</h4>
            <p>
              {hasEdits
                ? 'With current orders, eligible stock, open purchases and shelf minimums, this BOM gives the same material quantities and recommendations.'
                : 'This BOM matches the source. Change a component or quantity to compare what the shop would need to make or buy.'}
            </p>
          </div>
        </div>
      ) : (
        <>
          <div className="mi-title">
            <h4>
              {changes.length} affected {changes.length === 1 ? 'part' : 'parts'}
            </h4>
            <p>Current MRP quantities compared with this BOM.</p>
          </div>
          <div className="ea-view-choices" aria-label="Filter material changes">
            {directions
              .filter(([key]) => counts[key])
              .map(([key, name]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={selected === key}
                  onClick={() => setFilter(key)}
                >
                  {name} <b>{counts[key]}</b>
                </button>
              ))}
          </div>
          <label className="ea-search-field mi-search">
            <Search size={15} aria-hidden />
            <input
              type="search"
              aria-label="Search affected parts"
              placeholder="Search affected parts"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          {visible.length ? (
            <div className="mi-table-scroll">
              <table className="mi-table" aria-label="Changes to material requirements">
                <thead>
                  <tr>
                    <th>Component</th>
                    <th>Order demand</th>
                    <th>Net shortage</th>
                    <th>Proposed action</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((row) => {
                    const { before, after } = row;
                    const unit = row.unit || '';
                    const open = expanded === row.part_number;
                    const trend = direction(row);
                    return (
                      <Fragment key={row.part_number}>
                        <tr>
                          <th scope="row">
                            <div className="mi-part">
                              <button
                                className="mi-expand"
                                type="button"
                                aria-label={'Quantity breakdown for ' + row.part_number}
                                aria-expanded={open}
                                onClick={() => setExpanded(open ? '' : row.part_number)}
                              >
                                <ChevronRight size={16} aria-hidden />
                              </button>
                              <div>
                                <PartNumberLink partNumber={row.part_number} />
                                {row.description && <small>{row.description}</small>}
                                {row.category && <PartTypeBadge typeName={row.category} />}
                              </div>
                            </div>
                          </th>
                          <td className="mi-number">
                            {before.order_demand !== after.order_demand && (
                              <span>{quantity(before.order_demand)} → </span>
                            )}
                            {quantity(after.order_demand, unit)}
                          </td>
                          <td className="mi-number" data-trend={trend}>
                            {before.to_make !== after.to_make && (
                              <span>{quantity(before.to_make)} → </span>
                            )}
                            {quantity(after.to_make, unit)}{' '}
                            {trend === 'more' ? (
                              <ArrowUp size={14} aria-label="Increased" />
                            ) : trend === 'less' ? (
                              <ArrowDown size={14} aria-label="Decreased" />
                            ) : null}
                          </td>
                          <td>
                            {after.recommendation || after.method}
                            <small>
                              {before.recommendation &&
                              before.recommendation !== after.recommendation
                                ? 'Previously: ' + before.recommendation
                                : ''}
                            </small>
                          </td>
                        </tr>
                        {open && (
                          <tr className="mi-detail">
                            <td colSpan={4}>
                              <table aria-label={'Quantity breakdown for ' + row.part_number}>
                                <thead>
                                  <tr>
                                    <th>Planning quantity</th>
                                    <th>Current</th>
                                    <th>Proposed</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {breakdown.map(([k, label]) => (
                                    <tr key={k}>
                                      <th scope="row">{label}</th>
                                      <td>{positionValue(before, k, unit)}</td>
                                      <td>{positionValue(after, k, unit)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p role="status">No affected parts match this search.</p>
          )}
        </>
      )}
    </section>
  );
}
