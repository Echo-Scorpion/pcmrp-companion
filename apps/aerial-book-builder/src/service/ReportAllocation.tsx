import { useEffect, useState } from 'react';
import { readServiceReportJob } from './client';
import { PartNumberLink } from './PartNumberLink';
import { reportExplanation } from './reportExplanation';
import { supplySource } from './purchasingEvidence';
import type {
  ReportExplanation,
  ReportReceipt,
  ReportTableRow,
  ReportWorkResponse,
} from './generated/types.gen';

const timing = {
  expected: 'expected by need',
  after_need: 'after need',
  overdue: 'overdue',
  undated: 'date unknown',
  need_unknown: 'need date unknown',
};

function Receipt({ receipt }: { receipt: ReportReceipt }) {
  return (
    <div className={receipt.timing === 'expected' ? '' : 'text-amber-300'}>
      {supplySource({ kind: 'purchase_line', supply_id: receipt.supply_id })} · {receipt.quantity}
      {receipt.available_date && ' · ' + receipt.available_date} · {timing[receipt.timing]}
    </div>
  );
}

function OrderBreakdown({ row, detail }: { row: ReportTableRow; detail: ReportExplanation }) {
  return (
    <div className="space-y-2">
      <h4 className="font-semibold text-lift">Order breakdown</h4>
      <div className="max-h-56 overflow-auto">
        <table aria-label="Order contributions" className="workspace-data w-full tabular-nums">
          <thead>
            <tr>
              <th scope="col" className="p-2 text-left">
                Sales Order
              </th>
              <th scope="col" className="p-2 text-right">
                Required
              </th>
              <th scope="col" className="p-2 text-right">
                To make
              </th>
            </tr>
          </thead>
          <tbody>
            {detail.contributions.map((group) => (
              <tr key={group.sales_order}>
                <th scope="row" className="p-2 text-left font-normal">
                  {group.sales_order}
                </th>
                <td className="p-2 text-right">{group.required}</td>
                <td className="p-2 text-right">{group.to_make}</td>
              </tr>
            ))}
            <tr>
              <th scope="row" className="p-2 text-left font-normal">
                Unassigned to selected orders
              </th>
              <td className="p-2 text-right">{detail.unassigned_required}</td>
              <td className="p-2 text-right">{detail.unassigned_to_make}</td>
            </tr>
          </tbody>
          <tfoot className="border-t border-surface-3">
            <tr>
              <th scope="row" className="p-2 text-left">
                Report row
              </th>
              <td className="p-2 text-right">{row.qty_required}</td>
              <td className="p-2 text-right">{row.net_needed}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-xs text-steel">
        Other demand is excluded. Supply allocated outside this selection was{' '}
        {detail.allocated_elsewhere}.
      </p>
    </div>
  );
}

function MaterialLimit({ row, detail }: { row: ReportTableRow; detail: ReportExplanation }) {
  const starts = detail.material_starts;
  return (
    <div className="space-y-2">
      <h4 className="font-semibold text-lift">Material limit</h4>
      {starts === null ? (
        <p>
          {row.net_needed === 0
            ? 'No manufacturing quantity on this row.'
            : 'No direct material requirement was recorded for this row.'}
        </p>
      ) : (
        <>
          <p>
            Assigned stock supports{' '}
            <strong className="text-lift">
              {starts} of {row.net_needed}
            </strong>{' '}
            whole starts. Each build uses its own allocations. This estimate excludes labor and
            reserves no stock.
          </p>
          <div className="max-h-64 overflow-auto">
            <table
              aria-label="Assigned materials"
              className="workspace-data w-full text-left tabular-nums"
            >
              <thead>
                <tr>
                  {[
                    'Component',
                    'Required',
                    'Stock assigned',
                    'Starts supported',
                    'Incoming supply',
                  ].map((name) => (
                    <th key={name} scope="col" className="p-2">
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {detail.materials.map((part) => (
                  <tr key={part.part_number}>
                    <th scope="row" className="p-2 text-left font-normal">
                      <PartNumberLink partNumber={part.part_number} />
                      {part.limiting && (
                        <span className="block text-xs font-medium text-amber-300">
                          Limits starts
                        </span>
                      )}
                    </th>
                    <td className="p-2">{part.required}</td>
                    <td className="p-2">{part.on_hand}</td>
                    <td className="p-2">{part.supports}</td>
                    <td className="p-2">
                      {part.receipts.length
                        ? part.receipts.map((receipt, index) => (
                            <Receipt key={index} receipt={receipt} />
                          ))
                        : 'None assigned'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-steel">
            Direct requirements include BOM offsets. Incoming supply is shown separately and does
            not count as stock on hand.
          </p>
        </>
      )}
    </div>
  );
}

export default function ReportAllocation({
  job,
  row,
  salesOrders,
}: {
  job: ReportWorkResponse;
  row: ReportTableRow;
  salesOrders: readonly string[];
}) {
  const [result, setResult] = useState<ReportExplanation | 'unavailable' | 'missing' | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    void readServiceReportJob({
      body: { job_id: job.job_id, explain_part: row.part_number },
      headers: { 'X-PCMRP-Contract': 'companion-v1' },
      signal: stop.signal,
    })
      .then(({ data }) => {
        if (stop.signal.aborted) return;
        if (!data) throw new Error('Report unavailable');
        setResult(reportExplanation(data, job, row, salesOrders) ?? 'missing');
      })
      .catch(() => {
        if (!stop.signal.aborted) setResult('unavailable');
      });
    return () => stop.abort();
  }, [job, row, salesOrders, attempt]);
  if (!result)
    return (
      <p role="status" className="text-sm text-steel">
        Reading saved allocations…
      </p>
    );
  if (result === 'missing')
    return (
      <p className="text-sm text-steel">
        This calculation has no retained order or material breakdown.
      </p>
    );
  if (result === 'unavailable')
    return (
      <p role="status" className="text-sm text-steel">
        Saved allocations could not be verified.{' '}
        <button
          className="workspace-button"
          onClick={() => {
            setResult(null);
            setAttempt(attempt + 1);
          }}
        >
          Retry breakdown
        </button>
      </p>
    );
  return (
    <section
      aria-label="Captured Report allocations"
      className="space-y-4 border-b border-surface-3 pb-3 text-sm"
    >
      <OrderBreakdown row={row} detail={result} />
      <MaterialLimit row={row} detail={result} />
    </section>
  );
}
