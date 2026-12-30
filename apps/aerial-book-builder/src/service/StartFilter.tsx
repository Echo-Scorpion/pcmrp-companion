import type { InventoryRow } from './generated/types.gen';
import { latestStart, leadSources } from './planStarts';
import { formatPurchasingQuantity as count } from './purchasingEvidence';
import './planStarts.css';

export function StartFilter({
  cutoff,
  onChange,
}: {
  cutoff: string | null;
  onChange: (date: string | null) => void;
}) {
  return (
    <div className="mrp-start-choice">
      <button
        type="button"
        className="settings-button"
        aria-pressed={cutoff !== null}
        onClick={() => onChange(cutoff === null ? '' : null)}
      >
        {cutoff === null ? 'Sort by latest start' : 'Restore full list'}
      </button>
      {cutoff !== null && (
        <label>
          Start by
          <input
            type="date"
            value={cutoff}
            onChange={(event) => onChange(event.currentTarget.value)}
          />
        </label>
      )}
    </div>
  );
}

export function StartDate({ row, asOf }: { row: InventoryRow; asOf: string }) {
  const date = latestStart(row);
  return (
    <small className="mrp-start-date" data-past={!!date && date < asOf}>
      {date ? (
        <>
          <strong>
            {date < asOf ? 'Past start' : 'Start by'} {date}
          </strong>
          {count(row.lead_days)} d · {leadSources[row.lead_source]}
        </>
      ) : row.replenishment_basis?.first_order_need ? (
        'Lead unknown'
      ) : (
        'No dated start'
      )}
    </small>
  );
}
