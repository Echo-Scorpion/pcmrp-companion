import { Plus, X } from 'lucide-react';
import { displayDate } from './purchaseProjection';
import { maxPromiseDates, type Portion, type PromiseLine } from './purchasePromises';

function blank(promised_date = ''): Portion {
  return { promised_date, stock_quantity: '' };
}

export function SplitPromiseEditor({
  item,
  single,
  allowSplit,
  acknowledged,
  defaultDate,
  count,
  setDate,
  setRows,
}: {
  item: PromiseLine;
  single: boolean;
  allowSplit: boolean;
  acknowledged: string;
  defaultDate: string;
  count: number;
  setDate: (value: string) => void;
  setRows: (rows?: Portion[]) => void;
}) {
  const { line, timing, rows, check, date } = item;
  const { part_number: part, stock_unit: unit } = line;
  const canSplit = allowSplit && !timing.closed && timing.open != null;
  if (single && !canSplit && !rows && !timing.portions.length) return null;

  function update(index: number, values: Partial<Portion>) {
    setRows(rows?.map((row, i) => (i === index ? { ...row, ...values } : row)));
  }

  return (
    <section className="po-split-editor" aria-label={'Supplier delivery for ' + part}>
      <div className="po-split-heading">
        <div>
          <strong>{part}</strong> · {line.description}
          <small>
            {timing.open != null && timing.open + ' ' + unit + ' open · '}
            Requested {displayDate(timing.requested)}
          </small>
        </div>
        {!rows && !single && (
          <input
            type="date"
            aria-label={'Promised date for ' + part}
            min={acknowledged}
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        )}
        {rows ? (
          <button type="button" onClick={() => setRows()}>
            {timing.closed ? 'Keep in history' : 'Use one date'}
          </button>
        ) : (
          canSplit && (
            <button
              type="button"
              aria-label={'Split delivery for ' + part}
              disabled={count + (timing.portions.length || 2) > maxPromiseDates}
              onClick={() =>
                setRows(
                  timing.portions.length ? timing.portions : [blank(date || defaultDate), blank()],
                )
              }
            >
              Split delivery
            </button>
          )
        )}
      </div>
      {!rows && !!timing.portions.length && (
        <small>
          The previous split will stay in the order history.
          {!timing.closed &&
            !date &&
            !defaultDate &&
            ' Saving now will leave this part without a promised date.'}
        </small>
      )}
      {rows && timing.closed && (
        <small>
          This line is complete. Keep the previous split in history before saving a new
          confirmation.
        </small>
      )}
      {rows && check && !timing.closed && (
        <>
          {timing.review && (
            <small className="po-caution">
              The previous split covered {timing.total} {unit}. Confirm which dates still apply to
              the open stock.
            </small>
          )}
          {rows.map((row, index) => (
            <div className="po-split-row" key={index}>
              <label>
                Delivery date {index + 1}
                <input
                  aria-label={'Delivery date ' + (index + 1) + ' for ' + part}
                  type="date"
                  required
                  min={acknowledged}
                  value={row.promised_date}
                  onChange={(event) => update(index, { promised_date: event.target.value })}
                />
              </label>
              <label>
                Stock quantity ({unit})
                <input
                  aria-label={'Stock quantity ' + (index + 1) + ' for ' + part}
                  inputMode="decimal"
                  required
                  value={row.stock_quantity}
                  onChange={(event) => update(index, { stock_quantity: event.target.value })}
                />
              </label>
              {rows.length > 2 && (
                <button
                  type="button"
                  aria-label={'Remove delivery ' + (index + 1) + ' for ' + part}
                  onClick={() => setRows(rows.filter((_, i) => i !== index))}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
          <div className="po-split-heading">
            <button
              type="button"
              disabled={count >= maxPromiseDates}
              onClick={() => setRows([...rows, blank()])}
            >
              <Plus size={15} aria-hidden="true" /> Add delivery
            </button>
            <div role="status">
              <strong>
                {check.total} of {timing.open ?? '—'} {unit} scheduled
              </strong>
              {check.late != null && (
                <span className={check.late === '0' ? undefined : 'po-caution'}>
                  {' '}
                  · {check.late} {unit} late
                </span>
              )}
              {check.problem && <small className="po-caution">{check.problem}</small>}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
