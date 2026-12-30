import type { PickRow, PickSheetResponse } from './generated/types.gen';
import { areas, rowKey, type PickRoute } from './pickingRows';

type Props = {
  sheet: PickSheetResponse;
  route: PickRoute;
  selected?: string;
  disabled?: boolean;
  forPrint?: boolean;
  onSelect?: (row: PickRow) => void;
};

// Screen and paper share the same filtered rows, order, demand references and source warning.
export function PickDocument({
  sheet,
  route,
  selected,
  disabled,
  onSelect,
  forPrint = !onSelect,
}: Props) {
  const manual = !sheet.plan.jobs[0]?.released_at;
  const check = sheet.source_check;
  const verified =
    !check.overdue && (check.outcome === 'unchanged' || check.outcome === 'published');
  const title = manual ? 'Work Order pick sheet' : 'Released job pick sheet';
  const count =
    route.rows.length +
    ' of ' +
    sheet.plan.rows.length +
    (sheet.plan.rows.length === 1 ? ' row' : ' rows');
  const date = sheet.business_date + ' · Journal #' + sheet.revision;
  const source =
    'Source ' + sheet.generation_id.slice(0, 12) + (verified ? ' · Verified' : ' · Check required');
  return (
    <article className="pick-document">
      <header>
        <div>
          <h2>{title}</h2>
          <p>
            {route.label} · {count}
          </p>
        </div>
        <div className="pick-stamp">
          <p>{date}</p>
          <p>{source}</p>
        </div>
      </header>
      <ul className="pick-demand" aria-label="Demand on this sheet">
        {sheet.plan.jobs.map((job) => (
          <li key={job.job_id}>
            <strong>{job.job_id}</strong> · {job.part_number}{' '}
            {job.revision && 'rev ' + job.revision} · {job.quantity} {job.unit || 'unit unknown'}
            {job.required_on && ' · Due ' + job.required_on}
            {!manual &&
              ' · ' +
                job.finished +
                ' received · ' +
                job.remaining_output +
                ' left · Material issued for ' +
                job.receivable +
                ' more'}
            {job.completed_at && ' · Labor completed'}
            {job.problem && <span className="pick-warning"> · {job.problem}</span>}
          </li>
        ))}
      </ul>
      <p className="pick-caption">
        {manual
          ? 'Paper instructions only. Prior issues are unknown. Check the Work Order before gathering.'
          : 'Rehearsal only. Take is the amount to gather here. Counts for a split line repeat across areas. Use the job and line to match each pick.'}
      </p>
      {!verified && (
        <p className="pick-warning">
          Inventory needs a successful check. Verify stock before using this sheet.
        </p>
      )}
      <div className="pick-scroll" tabIndex={0} role="region" aria-label="Pick sheet lines">
        <table className="pick-lines">
          {forPrint && (
            <colgroup>
              {Array.from({ length: manual ? 9 : 12 }, (_, i) => (
                <col key={i} />
              ))}
            </colgroup>
          )}
          <thead>
            {forPrint && route.rows.length > 0 && (
              <tr className="pick-sheet-stamp">
                <td colSpan={manual ? 9 : 12}>
                  <div className="pick-stamp-line">
                    <div>
                      <strong>
                        {title} · {manual ? 'Paper instructions only' : 'Rehearsal only'} · {count}
                      </strong>
                      {date} · {source}
                    </div>
                    <p className="pick-signature">
                      Picked by _____________________ &nbsp; Time _________ &nbsp; Checked by
                      _____________________
                    </p>
                  </div>
                </td>
              </tr>
            )}
            <tr>
              <th scope="col">Area / bin</th>
              <th scope="col">Part / trace</th>
              <th scope="col">Order / line</th>
              <th scope="col">Required</th>
              {!manual && (
                <>
                  <th scope="col">Held</th>
                  <th scope="col">Movements</th>
                  <th scope="col">Production</th>
                </>
              )}
              <th scope="col">To pick</th>
              <th scope="col">Free</th>
              <th scope="col">Take</th>
              <th scope="col">Short</th>
              <th scope="col" aria-label="Paper check">
                ✓
              </th>
            </tr>
          </thead>
          <tbody>
            {route.rows.map((row) => {
              const key = rowKey(row);
              return (
                <tr key={key} data-selected={selected === key}>
                  <td>
                    {areas[row.area]}
                    <strong>{row.bin || 'No bin'}</strong>
                  </td>
                  <td>
                    {onSelect ? (
                      <button
                        type="button"
                        className="pick-part"
                        disabled={disabled}
                        aria-pressed={selected === key}
                        aria-label={
                          'Select ' +
                          row.part_number +
                          ' for ' +
                          row.job_id +
                          ' line ' +
                          row.line_id +
                          ' in ' +
                          areas[row.area]
                        }
                        onClick={() => onSelect(row)}
                      >
                        {row.part_number}
                      </button>
                    ) : (
                      <strong>{row.part_number}</strong>
                    )}
                    <small>{row.description}</small>
                    {row.trace.map((trace) => (
                      <small key={trace}>{trace}</small>
                    ))}
                    {!!row.trace_extra && (
                      <small className="pick-warning">
                        {row.trace_extra} more labels in the movement journal
                      </small>
                    )}
                    {row.problem && <small className="pick-warning">{row.problem}</small>}
                  </td>
                  <td>
                    <strong>{row.job_id}</strong>
                    <small>{row.line_id}</small>
                  </td>
                  <td>
                    {row.required} {row.unit || '?'}
                  </td>
                  {!manual && (
                    <>
                      <td>
                        {row.gathered} gathered<small>{row.staged} staged</small>
                      </td>
                      <td>
                        {row.issued} issued<small>{row.returned} returned</small>
                      </td>
                      <td>
                        {row.wip} WIP<small>{row.scrapped} scrap</small>
                        <small>{row.consumed} used</small>
                      </td>
                    </>
                  )}
                  <td>{row.remaining}</td>
                  <td>{row.free || '—'}</td>
                  <td className="pick-take">{row.problem ? '—' : row.suggested}</td>
                  <td data-short={row.short !== '0'}>{row.problem ? '—' : row.short}</td>
                  <td>
                    <span className="pick-box" aria-hidden="true" />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!route.rows.length && (
        <p role="status">
          {sheet.plan.rows.length
            ? 'No lines match these filters.'
            : 'No direct components on this order.'}
        </p>
      )}
    </article>
  );
}
