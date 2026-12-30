import { Fragment, useId, useState } from 'react';
import Big from 'big.js';
import type {
  JobProgress,
  JobRelease,
  MaterialBalance,
  PacketInspection,
} from './generated/types.gen';
import { PartNumberLink } from './PartNumberLink';

const time = (value: string) => new Date(value).toLocaleString();
const words = (value: string) => value.replaceAll('_', ' ');
const pageSize = 75;

function MovementHistory({ line }: { line: MaterialBalance }) {
  const prefix = useId();
  const positions = new Map(
    line.movements.map((movement, index) => [movement.movement_id, prefix + '-' + index]),
  );
  if (!line.movements.length) return <p>No issues or returns posted for this line.</p>;
  return (
    <table className="workspace-data text-left w-full" aria-label="Original job movements">
      <thead>
        <tr>
          {['Movement', 'Kind', 'Quantity', 'Posted', 'Original issue'].map((name) => (
            <th className="p-2" scope="col" key={name}>
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {line.movements.map((row) => (
          <tr key={row.movement_id}>
            <th className="p-2" id={positions.get(row.movement_id)} scope="row" tabIndex={-1}>
              {row.movement_id}
            </th>
            <td className="p-2">{words(row.kind)}</td>
            <td className="p-2">{row.quantity}</td>
            <td className="p-2">{time(row.posted_at)}</td>
            <td className="p-2">
              {row.original_issue_id ? (
                <button
                  type="button"
                  className="text-accent underline"
                  onClick={() => {
                    const target = positions.get(row.original_issue_id!);
                    if (target) document.getElementById(target)?.focus();
                  }}
                >
                  Go to {row.original_issue_id}
                </button>
              ) : (
                '—'
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Materials({ status }: { status: PacketInspection }) {
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState(0);
  const prefix = useId();
  const { components, materials } = status;
  const byLine = new Map(materials?.lines.map((line) => [line.component_number, line]));
  const first = page * pageSize;
  if (!components.length) return <p className="text-steel">No direct components in this packet.</p>;
  return (
    <details className="space-y-2" open={!!materials || undefined}>
      <summary className="cursor-pointer font-semibold text-lift">
        Component requirements and movements · {components.length}
      </summary>
      <p className="text-xs text-steel">
        Packet quantities are instructions. Outstanding is the released requirement less issues plus
        returns and scrap. Check gathered and staged stock in Pick Lists before collecting more.
      </p>
      {materials && (
        <p className="text-xs text-steel">Movements checked {time(materials.observed_at)}</p>
      )}
      <div className="overflow-auto max-h-96">
        <table
          className="workspace-data text-left w-full tabular-nums"
          aria-label="Job component balances"
        >
          <thead className="bg-surface-2">
            <tr>
              {[
                'Component',
                'Packet',
                'Job required',
                'Issued',
                'Returned',
                'Outstanding',
                'Evidence',
              ].map((label) => (
                <th key={label} scope="col" className="p-2">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {components.slice(first, first + pageSize).map((component) => {
              const number = component.component_number;
              const line = byLine.get(number);
              const id = prefix + '-' + number;
              return (
                <Fragment key={number}>
                  <tr>
                    <th scope="row" className="p-2 font-normal">
                      <PartNumberLink partNumber={component.part_number} />
                      <span className="block text-xs text-steel">
                        Line {number}
                        {component.item_number && ' · item ' + component.item_number} ·{' '}
                        {component.uom.trim() || (line ? 'job unit ' + line.uom : 'unit unknown')}
                      </span>
                      <span className="block text-xs text-steel whitespace-normal max-w-60">
                        {component.description}
                      </span>
                    </th>
                    <td className="p-2">{component.packet_required}</td>
                    {line ? (
                      <>
                        <td className="p-2">{line.required}</td>
                        <td className="p-2">
                          {line.issued}
                          {new Big(line.scrapped).gt(0) && (
                            <span className="block text-warning">Scrapped {line.scrapped}</span>
                          )}
                        </td>
                        <td className="p-2">{line.returned}</td>
                        <td className="p-2 font-semibold">
                          {line.outstanding}
                          {new Big(line.excess).gt(0) && (
                            <span className="block text-warning">Excess {line.excess}</span>
                          )}
                        </td>
                        <td className="p-2">
                          <button
                            type="button"
                            className="workspace-button"
                            aria-expanded={open === number}
                            aria-controls={open === number ? id : undefined}
                            onClick={() => setOpen(open === number ? 0 : number)}
                          >
                            {open === number ? 'Hide movements' : 'Movements'} ·{' '}
                            {line.movements.length}
                          </button>
                        </td>
                      </>
                    ) : (
                      <td className="p-2 text-steel" colSpan={5}>
                        Unresolved · no verified job movements for this line
                      </td>
                    )}
                  </tr>
                  {line && open === number && (
                    <tr>
                      <td colSpan={7} className="p-3 bg-surface-2" id={id}>
                        <MovementHistory line={line} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {components.length > pageSize && (
        <div className="flex flex-wrap gap-2 items-center">
          <button
            type="button"
            className="workspace-button"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            Previous components
          </button>
          <span>
            {first + 1}–{Math.min(first + pageSize, components.length)} of {components.length}
          </span>
          <button
            type="button"
            className="workspace-button"
            disabled={first + pageSize >= components.length}
            onClick={() => setPage(page + 1)}
          >
            Next components
          </button>
        </div>
      )}
    </details>
  );
}

function Progress({ release, progress }: { release: JobRelease; progress: JobProgress }) {
  const operation = release.operations.find((step) => step.operation_id === progress.operation_id)!;
  return (
    <div className="space-y-2">
      <p>
        Last confirmed · {operation.operation_id} {operation.name} · {operation.work_center} ·{' '}
        {time(progress.confirmed_at)}
      </p>
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-surface-2 rounded p-3">
        {[
          ['Good', progress.good],
          ['Scrapped', progress.scrap],
          ['In process', progress.in_process],
          ['Good still needed', progress.remaining_good],
        ].map(([name, count]) => (
          <div key={name}>
            <dt className="text-xs text-steel">{name}</dt>
            <dd className="text-lg font-semibold tabular-nums">{count}</dd>
          </div>
        ))}
      </dl>
      {new Big(progress.over_target).gt(0) && (
        <p>Good units above target · {progress.over_target}</p>
      )}
      <p className={progress.replacement_decision === 'pending' ? 'text-warning' : 'text-steel'}>
        Replacement · {progress.replacement_quantity} · {words(progress.replacement_decision)}
      </p>
      <p className="text-xs text-steel">
        Totals for this operation checked {time(progress.observed_at)}. In-process units and scrap
        do not count as good output.
      </p>
    </div>
  );
}

export function WorkOrderStatus({ status }: { status: PacketInspection }) {
  const { packet, release, progress } = status;
  return (
    <section className="space-y-3 break-words text-sm" aria-label="Work Order verification">
      <div>
        <p className="font-mono break-all text-xs text-steel">{status.reference}</p>
        <p className="mt-1 font-medium text-lift">
          <PartNumberLink partNumber={packet.part_number} /> · Rev {packet.revision || 'unknown'} ·
          packet quantity {packet.quantity}
        </p>
      </div>
      {release ? (
        <>
          <div role="status">
            <h4 className="font-semibold text-lift">
              Job {release.job_id} · {words(release.state)}
            </h4>
            <p>
              Release {release.release_id} · routing {release.routing_revision} · target{' '}
              {release.target}
            </p>
            {new Big(release.target).cmp(packet.quantity) !== 0 && (
              <p className="text-warning">
                The released target differs from the packet quantity. Verify the current
                instructions with dispatch.
              </p>
            )}
          </div>
          <details>
            <summary className="cursor-pointer text-lift font-medium">
              Released routing · {release.operations.length} operations
            </summary>
            <ol className="mt-2 divide-y divide-surface-3">
              {release.operations.map((step) => (
                <li key={step.operation_id} className="py-2 flex flex-wrap gap-x-3">
                  <span className="font-medium">
                    {step.operation_id} {step.name}
                  </span>
                  <span>{step.work_center}</span>
                  <span className="text-steel">{words(step.state)}</span>
                </li>
              ))}
            </ol>
          </details>
          {progress ? (
            <Progress release={release} progress={progress} />
          ) : (
            <p className="text-steel">
              {release.state === 'correction_review'
                ? 'A correction is under review. Refresh after a decision to see confirmed totals.'
                : 'Current operation totals and replacement decisions are unverified.'}
            </p>
          )}
        </>
      ) : (
        <p role="status" className="text-warning">
          {status.state === 'preparation_only'
            ? 'Preparation only · dispatch confirms no release linked to this packet.'
            : status.state === 'unconnected'
              ? 'Saved preparation · dispatch is not connected. Release and routing are unverified.'
              : 'Release and routing could not be verified. Check the packet revision and contact dispatch.'}
        </p>
      )}
      {status.observed_at && (
        <p className="text-xs text-steel">
          Dispatch checked {time(status.observed_at)}
          {status.valid_until && ' · refresh by ' + time(status.valid_until)}
        </p>
      )}
      {!status.materials && !!status.components.length && (
        <p className="text-steel">Issued, returned and outstanding quantities are unresolved.</p>
      )}
      <Materials status={status} />
    </section>
  );
}
