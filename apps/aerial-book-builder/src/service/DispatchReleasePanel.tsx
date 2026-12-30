import { useSessionWork } from './sessionWork';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Plus, ArrowLeft, Search } from 'lucide-react';
import { Materials } from './DispatchTraveler';
import { millionths, positive, reference, toggle, validQuantity, when } from './dispatchFormat';
import type { DispatchSession } from './dispatchSession';
import type {
  DispatchComponent,
  DispatchDemand,
  DispatchEmployee,
  DispatchOperation,
  DispatchPreview,
  DispatchSelection,
  DispatchSources,
  DispatchSourcesQuery,
} from './generated/types.gen';

export type PacketSeed = {
  job_id: string;
  part_number: string;
  qty: number;
  business_date: string;
};
type Review = { selection: DispatchSelection; preview: DispatchPreview };
type Props = {
  page: DispatchSession;
  sources: DispatchSources;
  query: DispatchSourcesQuery;
  review: Review | null;
  packet?: PacketSeed;
};

export function CrewPicker({
  people,
  selected,
  change,
  label,
}: {
  people: DispatchEmployee[];
  selected: string[];
  change: (sids: string[]) => void;
  label: string;
}) {
  const [search, setSearch] = useState('');
  const visible = people.filter(
    (person) =>
      selected.includes(person.sid) ||
      person.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <fieldset className="dispatch-choices">
      <legend>
        {label} · {selected.length} selected
      </legend>
      {people.length > 8 && (
        <label>
          Find an employee
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      )}
      {!visible.length && (
        <p className="dispatch-muted">No eligible employees found. Check company access.</p>
      )}
      <div className="dispatch-options">
        {visible.map((person) => (
          <label key={person.sid} className="dispatch-check">
            <input
              type="checkbox"
              checked={selected.includes(person.sid)}
              disabled={selected.length >= 24 && !selected.includes(person.sid)}
              onChange={() => change(toggle(selected, person.sid))}
            />
            {person.name}
            {people.some((other) => other.sid !== person.sid && other.name === person.name) &&
              ' · ' + person.sid}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function DemandForm({
  reviewing,
  page,
  sources,
  demand,
  packet,
  onBack,
}: {
  page: DispatchSession;
  sources: DispatchSources;
  demand: DispatchDemand;
  packet?: PacketSeed;
  onBack: () => void;
  reviewing: boolean;
}) {
  const [qty, setQty] = useState(packet ? String(packet.qty) : (demand.quantity ?? '1'));
  const [build, setBuild] = useState(packet?.business_date ?? '');
  const [required, setRequired] = useState(demand.requested_on ?? '');
  const [ref, setRef] = useState(packet ? 'PDF ' + packet.job_id : '');
  const [pdf, setPdf] = useState(packet?.job_id ?? '');
  const form = useRef<HTMLFormElement>(null);
  const hint = useId();
  useLayoutEffect(() => {
    if (!reviewing) form.current?.querySelector('input')?.focus();
  }, [reviewing]);
  const edited =
    qty !== (packet ? String(packet.qty) : (demand.quantity ?? '1')) ||
    build !== (packet?.business_date ?? '') ||
    required !== (demand.requested_on ?? '') ||
    ref !== (packet ? 'PDF ' + packet.job_id : '') ||
    pdf !== (packet?.job_id ?? '');
  useSessionWork('dispatch', !reviewing && edited ? 'draft' : null);
  const exceeds =
    !!demand.demand_id &&
    !!demand.quantity &&
    validQuantity(demand.quantity) &&
    positive(qty) &&
    millionths(qty) > millionths(demand.quantity);
  const invalidPdf = !!pdf.trim() && !/^[a-f0-9]{32}$/i.test(pdf.trim());
  const issue = !positive(qty)
    ? 'Enter a quantity greater than zero with up to six decimal places.'
    : exceeds
      ? 'This exceeds the open quantity of ' +
        demand.quantity +
        '. Reduce the quantity or choose a different order line.'
      : invalidPdf
        ? 'Paste the 32-character ID from Generated PDFs or leave it blank.'
        : !demand.demand_id && !ref.trim()
          ? 'Name this separate build so workers can identify it.'
          : !build || !required
            ? 'Enter both the BOM build date and the required date.'
            : '';
  return (
    <form
      ref={form}
      className="dispatch-panel"
      onSubmit={(event) => {
        event.preventDefault();
        if (issue) return;
        void page.preview({
          generation_id: sources.generation_id,
          policy_revision: sources.policy_revision,
          part_number: demand.part_number,
          quantity: qty,
          required_on: required,
          build_on: build,
          ...(demand.demand_id ? { demand_id: demand.demand_id } : { reference: ref.trim() }),
          packet_id: pdf.trim().toLowerCase() || null,
        });
      }}
    >
      <h2>
        {demand.part_number} · {demand.description || 'Assembly'}
      </h2>
      {demand.sales_order && (
        <p>
          Sales order {demand.sales_order} · {demand.quantity} open · Requested{' '}
          {demand.requested_on || 'date unknown'}
          {demand.serial && ' · Serial ' + demand.serial}
        </p>
      )}
      {demand.sales_order && demand.line_key === null && (
        <p className="dispatch-warning">
          Line {demand.demand_id?.split(':').at(-1)} is one of several open lines for this order and
          part. Verify the line before release. Its number may change after a refresh.
        </p>
      )}
      <div className="dispatch-actions">
        {!demand.demand_id && (
          <label className="dispatch-grow">
            Separate build reference
            <input required value={ref} onChange={(e) => setRef(e.target.value)} maxLength={256} />
          </label>
        )}
        <label>
          Quantity
          <input
            required
            inputMode="decimal"
            value={qty}
            aria-invalid={!positive(qty) || exceeds}
            aria-describedby={!positive(qty) || exceeds ? hint : undefined}
            onChange={(e) => setQty(e.target.value)}
            maxLength={19}
          />
        </label>
        <label>
          Build date for BOM
          <input required type="date" value={build} onChange={(e) => setBuild(e.target.value)} />
        </label>
        <label>
          Required date
          <input
            required
            type="date"
            value={required}
            onChange={(e) => setRequired(e.target.value)}
          />
        </label>
      </div>
      {build && required && build > required && (
        <p className="dispatch-warning">The build date is later than the required date.</p>
      )}
      <label>
        Work Order PDF ID (optional)
        <input
          className="dispatch-pdf-id"
          aria-invalid={invalidPdf}
          aria-describedby={invalidPdf ? hint : undefined}
          value={pdf}
          onChange={(e) => setPdf(e.target.value)}
          maxLength={32}
          pattern="[A-Fa-f0-9]{32}"
          placeholder="Paste the ID from Generated PDFs"
        />
      </label>
      <p className="dispatch-muted">
        Only your own matching generated packet can be linked. Verify the build reference and dates
        before assigning workers.
      </p>
      <p
        id={hint}
        role="status"
        className={exceeds || invalidPdf || !positive(qty) ? 'dispatch-warning' : 'dispatch-muted'}
      >
        {issue ||
          'Review the bill of materials (BOM) next. You will choose the workers before release.'}
      </p>
      <div className="dispatch-actions">
        <button type="button" className="workspace-button" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden /> Change source
        </button>
        <button
          type="submit"
          className="workspace-primary"
          disabled={!!issue}
          aria-describedby={hint}
        >
          Review BOM
        </button>
      </div>
    </form>
  );
}

// DispatchOperation accepts at most 200 exact BOM occurrences. Preserve the
// original line numbers across a filter, including repeated part numbers.
const maxLinks = 200;

type MaterialChoices = {
  components: DispatchComponent[];
  selected: string[];
  change: (lines: string[]) => void;
};

function OperationMaterials(props: MaterialChoices) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>Attach BOM items and their instructions · {props.selected.length} selected</summary>
      {expanded && <OperationLines {...props} />}
    </details>
  );
}

export function OperationLines({ components, selected, change }: MaterialChoices) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const checked = new Set(selected);
  const lines = components
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(
      ({ line }) =>
        !query ||
        checked.has(line.line_id) ||
        [line.item_number, line.part_number, line.description, line.instruction].some((value) =>
          value.toLowerCase().includes(query),
        ),
    );
  return (
    <>
      {components.length > 8 && (
        <label>
          Find an item, part or instruction
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
      )}
      {selected.length >= maxLinks && (
        <p className="dispatch-warning" role="status">
          This operation has {maxLinks} items. Clear one to select another.
        </p>
      )}
      {!lines.length && (
        <p role="status" className="dispatch-muted">
          No matching items. Clear the search to see all lines.
        </p>
      )}
      <div className="dispatch-options">
        {lines.map(({ line, number }) => (
          <label className="dispatch-check" key={line.line_id}>
            <input
              type="checkbox"
              checked={checked.has(line.line_id)}
              disabled={selected.length >= maxLinks && !checked.has(line.line_id)}
              onChange={() => change(toggle(selected, line.line_id))}
            />
            Line {number} · {line.item_number} {line.part_number}
            {line.instruction && ' · ' + line.instruction}
          </label>
        ))}
      </div>
    </>
  );
}

function makeStep(index: number): DispatchOperation {
  return {
    name: index === 0 ? 'Assemble' : '',
    work_center: '',
    worker_sids: [],
    depends_on: index ? [index] : [],
    instruction: '',
    line_ids: [],
  };
}
function Routing({
  page,
  review,
  employees,
}: {
  page: DispatchSession;
  review: Review;
  employees: DispatchEmployee[];
}) {
  const {
    preview: { source, already_released, shipment },
  } = review;
  const [steps, setSteps] = useState<DispatchOperation[]>(() => [makeStep(0)]);
  const [revision, setRevision] = useState('1');
  const [shipmentConfirmed, setShipmentConfirmed] = useState(false);
  const stageHint = useId();
  const lastName = useRef<HTMLInputElement>(null);
  const focusAdded = useRef(false);
  useLayoutEffect(() => {
    if (focusAdded.current) {
      lastName.current?.focus();
      focusAdded.current = false;
    }
  }, [steps.length]);
  const unfinished = steps.findIndex(
    (step) => !step.name.trim() || !step.work_center.trim() || !step.worker_sids.length,
  );
  const issue = !revision.trim()
    ? 'Enter a routing revision.'
    : unfinished >= 0
      ? 'Operation ' + (unfinished + 1) + ' needs a name, a work center and at least one worker.'
      : shipment && !shipmentConfirmed
        ? 'Verify the listed Work Orders against the shipment before release.'
        : '';
  function update(index: number, fields: Partial<DispatchOperation>) {
    setSteps(steps.map((op, i) => (i === index ? { ...op, ...fields } : op)));
  }
  return (
    <div className="dispatch-stack">
      <section className="dispatch-panel">
        <div className="dispatch-bar">
          <h2>
            {source.part_number} · Revision {source.revision || 'unspecified'}
          </h2>
          <button type="button" className="workspace-button" onClick={page.editSelection}>
            Edit build details
          </button>
        </div>
        <p>
          <strong>{reference(source)}</strong> · Build {source.build_on} · Required{' '}
          {source.required_on} · {source.quantity} {source.unit}
        </p>
        <p className="dispatch-muted">
          Source captured {when(source.captured_at)}
          {source.demand.sales_order && (
            <>
              {' '}
              · {source.demand.quantity} open · {already_released} already assigned to unshipped
              work
            </>
          )}
        </p>
        {shipment && (
          <fieldset className="dispatch-choices">
            <legend>Verify finished work against the shipment</legend>
            <p>
              The sales line shows {shipment.quantity} {source.unit} more shipped since the last
              release. Check the shipping record before excluding these finished jobs from open
              demand.
            </p>
            <ul>
              {shipment.job_ids.map((id) => (
                <li key={id}>{id}</li>
              ))}
            </ul>
            <label className="dispatch-check">
              <input
                type="checkbox"
                checked={shipmentConfirmed}
                onChange={(e) => setShipmentConfirmed(e.target.checked)}
              />
              I verified the shipment covers all the listed Work Orders.
            </label>
          </fieldset>
        )}
        {source.packet && (
          <p>
            Matched Work Order PDF {source.packet.job_id} · {source.packet.page_count} page(s)
          </p>
        )}
        {!source.revision && (
          <p className="dispatch-warning">
            No revision was recorded in this source. The release will keep the exact captured BOM.
          </p>
        )}
        <Materials source={source} />
      </section>
      <section className="dispatch-panel">
        <div className="dispatch-bar">
          <h2>Routing and assignments</h2>
          <label>
            Routing revision
            <input
              value={revision}
              onChange={(e) => setRevision(e.target.value)}
              maxLength={256}
              required
            />
          </label>
        </div>
        <p className="dispatch-muted">
          Select earlier steps that must finish first. Steps without dependencies can run in
          parallel. Only assigned employees can clock in.
        </p>
        {steps.map((step, index) => (
          <fieldset className="dispatch-step" key={index}>
            <legend>Operation {index + 1}</legend>
            <div className="dispatch-actions">
              <label className="dispatch-grow">
                Operation name
                <input
                  ref={index === steps.length - 1 ? lastName : undefined}
                  required
                  value={step.name}
                  maxLength={256}
                  onChange={(e) => update(index, { name: e.target.value })}
                />
              </label>
              <label className="dispatch-grow">
                Work center
                <input
                  required
                  value={step.work_center}
                  maxLength={256}
                  onChange={(e) => update(index, { work_center: e.target.value })}
                />
              </label>
            </div>
            <CrewPicker
              label={'Workers for operation ' + (index + 1)}
              people={employees}
              selected={step.worker_sids}
              change={(worker_sids) => update(index, { worker_sids })}
            />
            {index > 0 && (
              <fieldset className="dispatch-choices">
                <legend>Must finish first</legend>
                <div className="dispatch-options">
                  {steps.slice(0, index).map((previous, n) => (
                    <label className="dispatch-check" key={n}>
                      <input
                        type="checkbox"
                        checked={step.depends_on?.includes(n + 1) ?? false}
                        onChange={() =>
                          update(index, {
                            depends_on: toggle(step.depends_on ?? [], n + 1).sort((a, b) => a - b),
                          })
                        }
                      />
                      {n + 1}. {previous.name || 'Unnamed operation'}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <label>
              Operation instruction
              <textarea
                rows={2}
                maxLength={2048}
                value={step.instruction ?? ''}
                onChange={(e) => update(index, { instruction: e.target.value })}
              />
            </label>
            <OperationMaterials
              components={source.components}
              selected={step.line_ids ?? []}
              change={(line_ids) => update(index, { line_ids })}
            />
          </fieldset>
        ))}
        <div className="dispatch-actions">
          <button
            className="workspace-button"
            disabled={steps.length >= 40}
            onClick={() => {
              focusAdded.current = true;
              setSteps([...steps, makeStep(steps.length)]);
            }}
          >
            <Plus size={16} aria-hidden /> Add operation
          </button>
          {steps.length > 1 && (
            <button className="workspace-button" onClick={() => setSteps(steps.slice(0, -1))}>
              Remove last operation
            </button>
          )}
        </div>
      </section>
      <section className="dispatch-panel dispatch-bar">
        <div>
          <h2>
            Release {source.quantity} {source.unit} of {source.part_number}
          </h2>
          <p>
            Approves this routing and sends {steps.length} operation{steps.length === 1 ? '' : 's'}{' '}
            to the assigned queues. Stock and printing stay unchanged.
          </p>
          {issue && (
            <p className="dispatch-warning" id={stageHint} role="status">
              {issue}
            </p>
          )}
        </div>
        <button
          type="button"
          className="workspace-primary"
          disabled={!!issue}
          aria-describedby={issue ? stageHint : undefined}
          onClick={() =>
            void page.release({ revision: revision.trim(), operations: steps }, shipmentConfirmed)
          }
        >
          Release to workers
        </button>
      </section>
    </div>
  );
}

export function DispatchReleasePanel({ page, sources, query, review, packet }: Props) {
  const [search, setSearch] = useState(query.query ?? '');
  const [selected, setSelected] = useState<DispatchDemand | undefined>(() =>
    packet ? sources.items.find((row) => row.part_number === packet.part_number) : undefined,
  );
  const origin = query.origin ?? 'order';
  const offset = query.offset ?? 0;
  return (
    <div className="dispatch-stack">
      <h2>New Work Order release</h2>
      {!selected ? (
        <section className="dispatch-panel">
          <div className="dispatch-actions" role="group" aria-label="Demand source">
            <button
              className="workspace-button"
              aria-pressed={origin === 'order'}
              onClick={() => {
                setSearch('');
                void page.sources({ origin: 'order' });
              }}
            >
              Open sales order
            </button>
            <button
              className="workspace-button"
              aria-pressed={origin === 'assembly'}
              onClick={() => {
                setSearch('');
                void page.sources({ origin: 'assembly' });
              }}
            >
              Separate build
            </button>
          </div>
          <form
            className="dispatch-actions"
            onSubmit={(e) => {
              e.preventDefault();
              void page.sources({ origin, query: search });
            }}
          >
            <label className="dispatch-grow">
              {origin === 'order' ? 'Order, assembly or serial' : 'Assembly or description'}
              <input
                type="search"
                maxLength={128}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <button type="submit" className="workspace-button">
              <Search size={15} aria-hidden /> Find
            </button>
          </form>
          <p className="dispatch-muted">
            Only captured assemblies with a BOM are shown. Source captured{' '}
            {when(sources.captured_at)}.
          </p>
          {sources.total ? (
            <div
              className="dispatch-table-scroll"
              tabIndex={0}
              role="region"
              aria-label="Available assemblies"
            >
              <table className="dispatch-table">
                <caption>
                  Showing {offset + 1}–{offset + sources.items.length} of {sources.total}
                </caption>
                <thead>
                  <tr>
                    {origin === 'order' && <th>Sales order</th>}
                    <th>Assembly</th>
                    <th>Description</th>
                    {origin === 'order' && (
                      <>
                        <th>Requested</th>
                        <th>Open</th>
                      </>
                    )}
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {sources.items.map((row) => (
                    <tr key={row.demand_id ?? row.part_number}>
                      {origin === 'order' && (
                        <td>
                          {row.sales_order}
                          <small>
                            {row.serial && 'Serial ' + row.serial + ' · '}Line{' '}
                            {row.demand_id?.split(':').at(-1)}
                          </small>
                        </td>
                      )}
                      <td>
                        <strong>{row.part_number}</strong>
                      </td>
                      <td>{row.description}</td>
                      {origin === 'order' && (
                        <>
                          <td>{row.requested_on || 'Unknown'}</td>
                          <td>{row.quantity}</td>
                        </>
                      )}
                      <td>
                        <button
                          type="button"
                          className="workspace-button"
                          aria-label={
                            'Select ' +
                            (row.sales_order ?? '') +
                            ' ' +
                            row.part_number +
                            (row.sales_order && row.line_key === null
                              ? ' line ' + row.demand_id?.split(':').at(-1)
                              : '')
                          }
                          onClick={() => setSelected(row)}
                        >
                          Select
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p role="status">No eligible assemblies found. Try a different search.</p>
          )}
          {(offset > 0 || offset + 50 < sources.total) && (
            <div className="dispatch-actions">
              <button
                className="workspace-button"
                disabled={!offset}
                onClick={() => void page.sources({ ...query, offset: offset - 50 })}
              >
                Previous 50
              </button>
              <button
                className="workspace-button"
                disabled={offset + 50 >= sources.total}
                onClick={() => void page.sources({ ...query, offset: offset + 50 })}
              >
                Next 50
              </button>
            </div>
          )}
        </section>
      ) : (
        <>
          <div hidden={!!review}>
            <DemandForm
              reviewing={!!review}
              page={page}
              sources={sources}
              demand={selected}
              packet={packet?.part_number === selected.part_number ? packet : undefined}
              onBack={() => setSelected(undefined)}
            />
          </div>
          {review && (
            <Routing
              key={review.preview.preview_id}
              page={page}
              review={review}
              employees={sources.employees}
            />
          )}
        </>
      )}
    </div>
  );
}
