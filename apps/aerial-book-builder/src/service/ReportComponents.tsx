import { PartNumberLink } from './PartNumberLink';
import { useEffect, useState } from 'react';
import PartTypeBadge from './PartTypeBadge';
import { ChevronRight } from 'lucide-react';
import { sameContext } from '../lib/remoteProtocol';
import { readReportComponents } from './client';
import ReportAllocation from './ReportAllocation';
import type {
  ReportTableRow,
  ReportWorkResponse,
  ReportComponentPage,
} from './generated/types.gen';

const button = 'rounded border border-surface-3 px-2 py-1 text-sm disabled:opacity-50';

export default function ReportComponents({
  job,
  row,
  salesOrders,
  stale,
  close,
}: {
  job: ReportWorkResponse;
  row: ReportTableRow;
  salesOrders: readonly string[];
  stale: boolean;
  close: () => void;
}) {
  const [location, setLocation] = useState<{
    path: { index: number; part: string; parentOffset: number }[];
    offset: number;
  }>({ path: [], offset: 0 });
  const [result, setResult] = useState<{
    location: typeof location;
    page?: ReportComponentPage;
    error?: string;
  } | null>(null);
  const { context, generation_id, policy_revision, business_date } = job;
  useEffect(() => {
    if (stale) return;
    const stop = new AbortController();
    void readReportComponents({
      headers: { 'X-PCMRP-Contract': 'companion-v1' },
      body: {
        part_number: row.part_number,
        path: location.path.map((entry) => entry.index),
        offset: location.offset,
      },
      signal: stop.signal,
    })
      .then(({ data }) => {
        if (stop.signal.aborted) return;
        if (!data || data.contract !== 'companion-v1' || !sameContext(context, data.context)) {
          setResult({ location, error: 'Component details are unavailable for this selection.' });
        } else if (
          data.generation_id !== generation_id ||
          data.policy_revision !== policy_revision ||
          data.result.business_date !== business_date
        ) {
          setResult({
            location,
            error:
              'The source, policy or planning date changed. Calculate a current Report before inspecting components.',
          });
        } else {
          setResult({ location, page: data.result });
        }
      })
      .catch(() => {
        if (!stop.signal.aborted)
          setResult({ location, error: 'Component details could not be loaded.' });
      });
    return () => stop.abort();
  }, [context, generation_id, policy_revision, business_date, row.part_number, location, stale]);
  const current = !stale && result?.location === location ? result : null;
  const page = current?.page;
  const parent = stale ? undefined : location.path.at(-1);
  return (
    <section
      aria-label="Report components"
      className="rounded border border-surface-3 p-3 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3
          className="font-semibold"
          aria-label={`Components of ${parent?.part ?? row.part_number}`}
        >
          Components of <PartNumberLink partNumber={parent?.part ?? row.part_number} />
        </h3>
        <button className={button} onClick={close}>
          Close components
        </button>
      </div>
      {!parent && <ReportAllocation job={job} row={row} salesOrders={salesOrders} />}
      {stale ? (
        <p className="text-sm text-steel">
          Saved allocations only. Calculate a current Report to browse the unit BOM.
        </p>
      ) : (
        <p className="text-sm text-steel">
          Component quantities are planned for one <PartNumberLink partNumber={row.part_number} />.
          The Report row requires {row.qty_required}, with {row.net_needed} to make.
        </p>
      )}
      {!!parent && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm">
            {[row.part_number, ...location.path.map((entry) => entry.part)].map((part, index) => (
              <span key={index}>
                {index > 0 && ' › '}
                <PartNumberLink partNumber={part} />
              </span>
            ))}
          </span>
          <button
            className={button}
            onClick={() =>
              setLocation({ path: location.path.slice(0, -1), offset: parent.parentOffset })
            }
          >
            Up one level
          </button>
        </div>
      )}
      {!stale && !current && <p role="status">Loading components…</p>}
      {current?.error && (
        <p role="alert">
          {current.error}{' '}
          <button className={button} onClick={() => setLocation({ ...location })}>
            Retry
          </button>
        </p>
      )}
      {page &&
        (page.total === 0 ? (
          <p>No direct components.</p>
        ) : (
          <div className="overflow-x-auto">
            <table
              className="workspace-data w-full text-sm text-left"
              aria-label="Component requirements"
            >
              <thead>
                <tr>
                  {[
                    'Part number',
                    'Description',
                    'Part type',
                    'Qty per parent',
                    'Required for one root',
                    'Stores + Paint',
                    'To make',
                  ].map((name) => (
                    <th key={name} scope="col" className="px-2 py-1">
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {page.rows.map((component, index) => (
                  <tr className="border-t border-surface-3" key={location.offset + index}>
                    <td className="p-2">
                      {component.has_children && (
                        <button
                          className="workspace-disclosure"
                          aria-label={`View components of ${component.part_number}`}
                          onClick={() =>
                            setLocation({
                              path: [
                                ...location.path,
                                {
                                  index: location.offset + index,
                                  part: component.part_number,
                                  parentOffset: location.offset,
                                },
                              ],
                              offset: 0,
                            })
                          }
                        >
                          <ChevronRight size={15} aria-hidden="true" />
                        </button>
                      )}{' '}
                      <PartNumberLink partNumber={component.part_number} />
                    </td>
                    <td className="p-2">{component.description}</td>
                    <td className="p-2">
                      <PartTypeBadge typeName={component.ticket_type} />
                    </td>
                    <td className="p-2">{component.qty_per}</td>
                    <td className="p-2">{component.qty_required}</td>
                    <td className="p-2">{component.on_hand}</td>
                    <td className="p-2" data-short={component.net_needed > 0}>
                      {component.net_needed}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      {page && page.total > page.rows.length && (
        <div className="flex gap-2 items-center">
          <button
            className={button}
            disabled={!location.offset}
            onClick={() => setLocation({ ...location, offset: Math.max(0, location.offset - 100) })}
          >
            Previous components
          </button>
          <span>
            {location.offset + 1}–{location.offset + page.rows.length} of {page.total}
          </span>
          <button
            className={button}
            disabled={location.offset + page.rows.length >= page.total}
            onClick={() => setLocation({ ...location, offset: location.offset + page.rows.length })}
          >
            Next components
          </button>
        </div>
      )}
    </section>
  );
}
