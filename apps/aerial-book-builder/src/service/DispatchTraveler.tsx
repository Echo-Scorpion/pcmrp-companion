import { PartNumberLink } from './PartNumberLink';
import type { DispatchJob, DispatchSource } from './generated/types.gen';
import { reference, statusText, when } from './dispatchFormat';

export function TravelerCode({ job }: { job: DispatchJob }) {
  const rows = job.qr_rows;
  if (
    !rows?.length ||
    rows.length > 177 ||
    rows.some((row) => row.length !== rows.length || !/^[01]+$/.test(row))
  )
    return null;
  const path = rows
    .flatMap((row, y) =>
      Array.from(row, (cell, x) => (cell === '1' ? 'M' + x + ' ' + y + 'h1v1h-1Z' : '')),
    )
    .join('');
  return (
    <svg
      className="dispatch-code"
      role="img"
      aria-label={'Job lookup QR for ' + job.job_id}
      viewBox={[-4, -4, rows.length + 8, rows.length + 8].join(' ')}
      shapeRendering="crispEdges"
    >
      <rect x="-4" y="-4" width="100%" height="100%" fill="white" />
      <path d={path} fill="black" />
    </svg>
  );
}

export function Materials({
  source,
  printing = false,
  linked,
}: {
  source: DispatchSource;
  printing?: boolean;
  linked?: ReadonlySet<string>;
}) {
  const comments = source.native_comments?.filter((note) => note.trim());
  return (
    <>
      {!!comments?.length && (
        <div className="dispatch-notes">
          <h3>BOM instructions</h3>
          {comments.map((text, index) => (
            <p key={index}>{text}</p>
          ))}
        </div>
      )}
      <div className="dispatch-table-scroll">
        <table className="dispatch-table">
          <caption>
            Direct components · {source.quantity} {source.unit} to build
          </caption>
          <thead>
            <tr>
              <th>Item</th>
              <th>Part number</th>
              <th>Description and instruction</th>
              <th>Per unit</th>
              <th>Total required</th>
            </tr>
          </thead>
          <tbody>
            {source.components.map((line) => (
              <tr key={line.line_id}>
                <td>{line.item_number || '—'}</td>
                <td>
                  {printing ? line.part_number : <PartNumberLink partNumber={line.part_number} />}
                </td>
                <td>
                  {line.description}
                  {!linked?.has(line.line_id) && line.instruction && (
                    <p className="dispatch-instruction">{line.instruction}</p>
                  )}
                </td>
                <td>{line.per_assembly}</td>
                <td>
                  <strong>
                    {line.quantity} {line.unit}
                  </strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** A print copy of the latest verified detail. The code carries only the public job ID. */
export function DispatchTraveler({ job }: { job: DispatchJob }) {
  const source = job.source;
  const linked = new Set(job.operations.flatMap((step) => step.line_ids));
  return (
    <article className="dispatch-print">
      <header>
        <div>
          <h1>Production traveler</h1>
          <strong>{job.job_id}</strong>
          <p>
            {source.part_number} · Revision {source.revision || 'unspecified'} · {source.quantity}{' '}
            {source.unit}
          </p>
          <p>{source.description}</p>
        </div>
        <TravelerCode job={job} />
      </header>
      <p>
        <strong>{reference(source)}</strong> · Build {source.build_on} · Required{' '}
        {source.required_on}
      </p>
      <p>
        Released {when(job.released_at)} · Routing {job.routing_revision} · Job version{' '}
        {job.version}
      </p>
      <p>
        <strong>{statusText(job.status)}</strong> as of {when(job.as_of)}. Sign in to My Work and
        check this ID before starting. Printing and scanning only identify the job.
      </p>
      {source.packet && (
        <p>
          Work Order PDF {source.packet.job_id} · Packet {source.packet.artifact_id}
        </p>
      )}
      <table className="dispatch-table">
        <caption>Released routing · {job.job_id}</caption>
        <thead>
          <tr>
            <th>Step</th>
            <th>Operation and instructions</th>
            <th>Work center</th>
            <th>After</th>
            <th>Status</th>
            <th>Good / left</th>
          </tr>
        </thead>
        <tbody>
          {job.operations.map((step) => (
            <tr key={step.progress.operation_id}>
              <td>{step.progress.operation_id}</td>
              <td>
                <strong>{step.name}</strong>
                {step.instruction && <p className="dispatch-instruction">{step.instruction}</p>}
                {source.components
                  .filter((item) => step.line_ids.includes(item.line_id))
                  .map((item) => (
                    <p className="dispatch-instruction" key={item.line_id}>
                      Item {item.item_number} {item.part_number}
                      {item.instruction &&
                        item.instruction.trim() !== step.instruction.trim() &&
                        ' · ' + item.instruction}
                    </p>
                  ))}
              </td>
              <td>{step.work_center}</td>
              <td>{step.depends_on.join(', ') || '—'}</td>
              <td>{statusText(step.progress.status)}</td>
              <td>
                {step.progress.good} / {step.progress.remaining}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Materials source={source} printing linked={linked} />
      <footer>
        My Work · {job.job_id} · Source captured {when(source.captured_at)} · BOM{' '}
        {source.bom_fingerprint.slice(0, 12)}
      </footer>
    </article>
  );
}
