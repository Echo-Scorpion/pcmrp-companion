import { useSessionWork } from './sessionWork';
import { useEffect, useId, useRef, useState, type FormEvent, type Ref } from 'react';
import { HistoryActor } from './HistoryActor';
import type {
  PickAction,
  PickCommand,
  PickHistory,
  PickJournalPage,
  PickJournalQuery,
  PickMovement,
  PickProgress,
  PickRow,
  PickSheetResponse,
} from './generated/types.gen';
import {
  areas,
  makePickCommand,
  movementLabels,
  movementOptions,
  PickFieldError,
  type MovementOption,
  type PickFields,
} from './pickingRows';

const notes: Record<PickAction['action'], string> = {
  gather: 'Hold material for this line. Free stock falls once when you gather.',
  stage: 'Move gathered material to the job. Staged material stays out of WIP.',
  issue: 'Move staged material into work in progress (WIP).',
  put_back:
    'Put unused gathered or staged material back in its original area. For issued parts, use Return from WIP.',
  return:
    'Enter only the unused amount from this issue. It goes back to the original area and reopens demand.',
  scrap: 'Remove damaged material from this issue. The job will need replacement material.',
  output:
    'Receive finished assemblies. Use whole serialized parts. Issued material and open charges follow the finished quantity.',
  final: 'Receive all remaining units. Check the issued quantities and charges before closing.',
  charge: 'Add a USD estimate to the remaining work. These amounts stay in the rehearsal.',
  reverse:
    'Undo the latest active movement on this job. The original and your reason stay in the journal.',
};

function trace(m: PickMovement) {
  return [m.lot && 'Lot ' + m.lot, m.serial && 'Serial ' + m.serial].filter(Boolean).join(' · ');
}

function optionLabel({ action, source, limit }: MovementOption) {
  if (!source) return movementLabels[action];
  const m = source.movement;
  const detail =
    action === 'reverse' ? movementLabels[m.action] + ' · ' + m.part_number : limit + ' ' + m.unit;
  return [movementLabels[action] + ' #' + source.revision, detail, trace(m)]
    .filter(Boolean)
    .join(' · ');
}

function referenceDetails({ action, source, limit }: MovementOption) {
  if (!source) return '';
  const m = source.movement;
  const amount = m.charge_type
    ? m.value != null
      ? m.value + ' USD'
      : 'Charge'
    : action === 'reverse'
      ? m.quantity + ' ' + m.unit
      : limit + ' ' + m.unit + ' open of ' + m.quantity + ' ' + m.unit;
  return [
    movementLabels[m.action] + ' #' + source.revision,
    m.part_number,
    m.line_id && 'Line ' + m.line_id,
    m.area && areas[m.area],
    m.bin,
    amount,
    trace(m),
  ]
    .filter(Boolean)
    .join(' · ');
}

function unavailable(sheet: PickSheetResponse, job: PickProgress, row?: PickRow) {
  if (!sheet.can_record)
    return 'This sheet is read only. Refresh after a successful inventory check to record movements.';
  if (job.remaining_output === '0') return 'All output has been received.';
  if (job.problem || row?.problem) return job.problem || row?.problem;
  if (job.receivable === job.remaining_output && !sheet.can_supervise)
    return 'A supervisor must record the final receipt for the remaining quantity.';
  if (row && row.short !== '0')
    return 'No free stock is allocated here. Check other areas or refresh after stock arrives.';
  const journal = sheet.plan.journal;
  if (journal && (journal.pages > 1 || journal.view !== 'all'))
    return 'Check Open material for earlier entries on this line.';
  return 'Check the movement journal. Receipts need every component and cannot split a serial.';
}

type Props = {
  sheet: PickSheetResponse;
  job: PickProgress;
  row?: PickRow;
  disabled: boolean;
  pending?: boolean;
  movementRef?: Ref<HTMLSelectElement>;
  onCommit: (command: PickCommand) => void;
};

export function PickActions({ movementRef, ...props }: Props) {
  const { sheet, job, row, disabled } = props;
  const options = movementOptions(sheet, job, row);
  const description = useId();
  const [selected, setSelected] = useState(0);
  const option = options[selected] ?? options[0];
  return (
    <section className="pick-actions" aria-label="Record a movement">
      <div className="pick-action-head">
        <div>
          <h3>
            {job.job_id} ·{' '}
            {row
              ? row.part_number + ' · ' + areas[row.area] + ' · Line ' + row.line_id
              : job.part_number}
          </h3>
          {row && (
            <p>
              {row.remaining} {row.unit} to gather · {row.gathered} held · {row.staged} staged ·{' '}
              {row.wip} in WIP
            </p>
          )}
        </div>
        {sheet.can_supervise && (
          <p>
            USD estimates · WIP {job.wip_value} · Received {job.output_value} · Scrap{' '}
            {job.scrap_value}
            {job.unpriced && (
              <span className="pick-warning"> · Unit cost missing on some issues</span>
            )}
          </p>
        )}
      </div>
      {sheet.plan.journal &&
        (sheet.plan.journal.pages > 1 || sheet.plan.journal.view !== 'all') && (
          <p>
            Movement choices use this journal page. Choose <strong>Open material</strong> below to
            find an older hold, stage or issue.
            {sheet.can_supervise &&
              ' Choose Reversible entries to correct the latest active movement for a job.'}
          </p>
        )}
      {option ? (
        <div className="pick-entry">
          <label>
            Movement
            <select
              ref={movementRef}
              aria-describedby={description}
              disabled={disabled}
              value={selected}
              onChange={(event) => setSelected(Number(event.target.value))}
            >
              {options.map((entry, index) => (
                <option key={index} value={index}>
                  {optionLabel(entry)}
                </option>
              ))}
            </select>
          </label>
          <MovementEntry key={selected} {...props} option={option} description={description} />
        </div>
      ) : (
        <p>{unavailable(sheet, job, row)}</p>
      )}
    </section>
  );
}

function MovementEntry({
  sheet,
  job,
  row,
  disabled,
  onCommit,
  pending = false,
  option,
  description,
}: Props & { option: MovementOption; description: string }) {
  const { action, limit, source } = option;
  const [error, setError] = useState<Error>();
  const errorId = useId();
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!(error instanceof PickFieldError)) return;
    const input = form.current?.elements.namedItem(error.field);
    if (input instanceof HTMLInputElement) input.focus();
  }, [error]);
  const feedback = (field: keyof PickFields) => {
    const invalid = error instanceof PickFieldError && error.field === field;
    return {
      'aria-invalid': invalid || undefined,
      'aria-describedby': invalid ? errorId : field === 'quantity' ? description : undefined,
    };
  };
  const [dirty, setDirty] = useState(false);
  useSessionWork('picking', dirty && !pending ? 'draft' : null);
  const output = action === 'output' || action === 'final';
  const needsReason = ['put_back', 'return', 'scrap', 'reverse', 'charge'].includes(action);
  const unit = output ? job.unit : row?.unit;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget)) as PickFields;
    try {
      const command = makePickCommand(sheet, job, row, option, fields);
      setError(undefined);
      onCommit(command);
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error('Check the movement fields.'));
    }
  }
  return (
    <form
      ref={form}
      onSubmit={submit}
      onChange={(event) => {
        if (error) setError(undefined);
        const fields = Array.from(event.currentTarget.elements);
        setDirty(
          fields.some((field) =>
            field instanceof HTMLInputElement
              ? field.value !== field.defaultValue
              : field instanceof HTMLSelectElement && field.selectedIndex > 0,
          ),
        );
      }}
      className="pick-form"
      autoComplete="off"
      onKeyDown={(e) => {
        // A scanner terminates text with Enter. Only the explicit button may post a movement.
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
      }}
    >
      <fieldset disabled={disabled}>
        <legend className="sr-only">
          {movementLabels[action]} for {job.job_id}
        </legend>
        {limit && (
          <label>
            Quantity ({unit})
            <input
              name="quantity"
              {...feedback('quantity')}
              className="pick-number"
              required
              inputMode="decimal"
              maxLength={19}
              defaultValue={action === 'output' ? '' : limit}
              readOnly={action === 'final'}
            />
          </label>
        )}
        {output && (
          <label>
            Receive {job.part_number} into
            <select name="area">
              <option value="STORES">Stores</option>
              <option value="AREA2">Paint</option>
            </select>
          </label>
        )}
        {(action === 'gather' || output) && (
          <>
            <label>
              Lot
              <input name="lot" maxLength={256} />
            </label>
            <label>
              Serial
              <input name="serial" maxLength={256} {...feedback('serial')} />
            </label>
          </>
        )}
        {action === 'issue' && sheet.can_supervise && (
          <label>
            Unit cost (USD)
            <input
              name="unit_cost"
              maxLength={19}
              inputMode="decimal"
              placeholder="Optional"
              {...feedback('unit_cost')}
            />
          </label>
        )}
        {action === 'charge' && (
          <>
            <label>
              Charge type
              <select name="charge_type">
                <option value="labor">Labor</option>
                <option value="material">Material</option>
                <option value="overhead">Overhead</option>
                <option value="outside_service">Outside service</option>
              </select>
            </label>
            <label>
              Amount (USD)
              <input
                name="amount"
                maxLength={15}
                required
                inputMode="decimal"
                {...feedback('amount')}
              />
            </label>
          </>
        )}
        {!['charge', 'reverse'].includes(action) && (
          <label>
            Unique ticket
            <input name="scan_id" maxLength={256} placeholder="Optional scan" />
          </label>
        )}
        {needsReason && (
          <label className="pick-reason">
            Reason
            <input name="reason" required maxLength={256} {...feedback('reason')} />
          </label>
        )}
        <button type="submit" className="workspace-button pick-primary">
          {'Record ' + movementLabels[action].toLowerCase().replace('wip', 'WIP')}
        </button>
      </fieldset>
      <p id={description}>
        {source && <strong className="pick-reference">{referenceDetails(option)}</strong>}
        {action === 'gather' && (
          <strong>
            Take up to {limit} {unit} here.{' '}
          </strong>
        )}
        {action === 'output' && (
          <strong>
            {job.receivable === job.remaining_output
              ? 'Enter less than ' + job.remaining_output
              : 'Enter up to ' + job.receivable}{' '}
            {unit}.{' '}
          </strong>
        )}
        {notes[action]}
      </p>
      {error && (
        <p role="alert" id={errorId}>
          {error.message}
        </p>
      )}
    </form>
  );
}

type JournalProps = {
  events: PickHistory[];
  journal?: PickJournalPage | null;
  canSupervise?: boolean;
  disabled?: boolean;
  onNavigate?: (request: Omit<PickJournalQuery, 'revision'>) => void;
};

export function PickJournal({ events, journal, canSupervise, disabled, onNavigate }: JournalProps) {
  const { view, page, pages, total } = journal ?? {
    view: 'all' as const,
    page: 1,
    pages: 1,
    total: events.length,
  };
  const change = (target: number, filter: PickJournalPage['view'] = view) =>
    onNavigate?.({ page: target, view: filter });
  const links = (entry: PickHistory, target: number) =>
    onNavigate?.({ view, page, links_revision: entry.revision, links_page: target });
  return (
    <section className="pick-journal" aria-label="Movement journal">
      <h3 aria-live="polite">
        Movement journal · {total} {total === 1 ? 'entry' : 'entries'}
        {pages > 1 && ' · Page ' + page + ' of ' + pages}
      </h3>
      {onNavigate && (pages > 1 || view !== 'all') && (
        <div className="pick-toolbar" role="group" aria-label="Journal entries">
          <button
            className="workspace-button"
            type="button"
            aria-pressed={view === 'all'}
            disabled={disabled || view === 'all'}
            onClick={() => change(1, 'all')}
          >
            All movements
          </button>
          <button
            className="workspace-button"
            type="button"
            aria-pressed={view === 'open'}
            disabled={disabled || view === 'open'}
            onClick={() => change(1, 'open')}
          >
            Open material
          </button>
          {canSupervise && (
            <button
              className="workspace-button"
              type="button"
              aria-pressed={view === 'reversible'}
              disabled={disabled || view === 'reversible'}
              onClick={() => change(1, 'reversible')}
            >
              Reversible entries
            </button>
          )}
        </div>
      )}
      {pages > 1 && onNavigate && (
        <form
          className="pick-toolbar"
          aria-label="Journal pages"
          onSubmit={(event) => {
            event.preventDefault();
            const target = Number(new FormData(event.currentTarget).get('page'));
            if (!disabled && Number.isSafeInteger(target) && target >= 1 && target <= pages)
              change(target);
          }}
        >
          <button
            className="workspace-button"
            type="button"
            disabled={disabled || page === 1}
            onClick={() => change(page - 1)}
          >
            Show newer entries
          </button>
          <label>
            Page
            <input
              key={view + page}
              type="number"
              className="pick-number"
              name="page"
              min="1"
              max={pages}
              defaultValue={page}
              required
              disabled={disabled}
            />
          </label>
          <span>of {pages}</span>
          <button className="workspace-button" type="submit" disabled={disabled}>
            Go to page
          </button>
          <button
            className="workspace-button"
            type="button"
            disabled={disabled || page === pages}
            onClick={() => change(page + 1)}
          >
            Show older entries
          </button>
        </form>
      )}
      {!events.length ? (
        <p>
          {view === 'open'
            ? 'No material remains open for these jobs.'
            : view === 'reversible'
              ? 'No active movement can be reversed.'
              : 'Recorded movements for these jobs will appear here.'}
        </p>
      ) : (
        <>
          <div className="pick-scroll" tabIndex={0} role="region" aria-label="Recorded movements">
            <table>
              <thead>
                <tr>
                  <th scope="col">Entry</th>
                  <th scope="col">Order / line</th>
                  <th scope="col">Movement</th>
                  <th scope="col">Material</th>
                  <th scope="col">Free stock change</th>
                  <th scope="col">Links / reason</th>
                  <th scope="col">Recorded by</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => {
                  const m = event.movement;
                  return (
                    <tr key={event.revision}>
                      <td>
                        <strong>#{event.revision}</strong>
                        <small>{event.generation_id.slice(0, 10)}</small>
                      </td>
                      <td>
                        {m.job_id}
                        <small>{m.line_id}</small>
                      </td>
                      <td>
                        {movementLabels[m.action]} {m.reference && ' #' + m.reference}
                        {m.charge_type && <small>{m.charge_type.replace('_', ' ')}</small>}
                        {m.value != null && <small>{m.value} USD</small>}
                        {event.reversed_by && <strong>Reversed by #{event.reversed_by}</strong>}
                      </td>
                      <td>
                        {m.part_number}
                        {!m.charge_type && ' · ' + m.quantity + ' ' + m.unit}
                        <small>{trace(m)}</small>
                        {event.open_quantity !== '0' && (
                          <small>
                            Open {event.open_quantity} {m.charge_type ? 'USD' : m.unit}
                          </small>
                        )}
                      </td>
                      <td>
                        {m.area ? areas[m.area] + ' · ' + m.stock_change : '—'}
                        <small>{m.bin}</small>
                      </td>
                      <td>
                        {m.scan_id && <small>Ticket {m.scan_id}</small>}
                        {m.uses?.map((use) => (
                          <small key={use.reference}>
                            #{use.reference} ·{' '}
                            {use.quantity === '0'
                              ? use.value
                                ? use.value + ' USD'
                                : 'Charge'
                              : use.quantity + ' used'}
                          </small>
                        ))}
                        {onNavigate && event.links_pages && event.links_pages > 1 && (
                          <div>
                            <small>
                              Links {event.links_page ?? 1} of {event.links_pages}
                            </small>
                            <button
                              type="button"
                              className="workspace-button"
                              aria-label={'Previous links for #' + event.revision}
                              disabled={disabled || (event.links_page ?? 1) === 1}
                              onClick={() => links(event, (event.links_page ?? 1) - 1)}
                            >
                              Previous
                            </button>
                            <button
                              type="button"
                              className="workspace-button"
                              aria-label={'Next links for #' + event.revision}
                              disabled={disabled || event.links_page === event.links_pages}
                              onClick={() => links(event, (event.links_page ?? 1) + 1)}
                            >
                              Next
                            </button>
                          </div>
                        )}
                        {m.reason}
                      </td>
                      <td>
                        <HistoryActor id={event.actor} name={event.actor_name} />
                        <small>
                          <time dateTime={event.recorded_at}>
                            {new Date(event.recorded_at).toLocaleString()}
                          </time>
                        </small>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
