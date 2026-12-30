import { useState, useEffect, useId, type FormEvent, type Ref } from 'react';
import { Check, Plus, Search, X } from 'lucide-react';
import { InventoryPicker } from './InventoryPicker';
import { useVisiblePickRequest } from './pickingVisit';
import type {
  PickHeader,
  PickJobsResponse,
  PickTicket,
  UserAccessResponse,
} from './generated/types.gen';
import { loadPickJobs, type Picker, type Selection } from './pickingClient';

type Props = {
  active: boolean;
  owner: Picker;
  access: UserAccessResponse;
  onOpen: (selection: Selection) => void;
  workOrders?: PickTicket[];
  focusRef?: Ref<HTMLElement>;
};

export function PickOrders({ active, owner, access, onOpen, workOrders, focusRef }: Props) {
  const dispatch = access.systems?.enabled.includes('dispatch');
  const [paper, setPaper] = useState(!dispatch || !!workOrders?.length);
  const [selected, setSelected] = useState<PickHeader[]>([]);
  const [tickets, setTickets] = useState<PickTicket[]>(workOrders ?? []);
  const help = useId();
  return (
    <section ref={focusRef} tabIndex={-1} className="pick-orders" aria-label="Choose orders">
      <div className="pick-toolbar">
        <div className="pick-switch" role="group" aria-label="Order source">
          <button
            type="button"
            aria-pressed={!paper}
            onClick={() => setPaper(false)}
            disabled={!dispatch}
          >
            Released jobs
          </button>
          <button type="button" aria-pressed={paper} onClick={() => setPaper(true)}>
            Work Orders
          </button>
        </div>
        <button
          className="workspace-button pick-primary"
          type="button"
          aria-describedby={help}
          disabled={paper ? !tickets.length : !selected.length}
          onClick={() =>
            onOpen(paper ? { work_orders: tickets } : { job_ids: selected.map((j) => j.job_id) })
          }
        >
          <Check size={16} /> Build pick sheet
        </button>
      </div>
      {!dispatch && (
        <p>Released jobs are unavailable. Use a Work Order to prepare a read-only sheet.</p>
      )}
      {paper ? (
        <PaperOrders
          active={active}
          owner={owner}
          access={access}
          tickets={tickets}
          onChange={setTickets}
          help={help}
        />
      ) : (
        <ReleasedOrders
          active={active}
          owner={owner}
          selected={selected}
          onChange={setSelected}
          onPaper={() => setPaper(true)}
          help={help}
        />
      )}
    </section>
  );
}

function ReleasedOrders({
  active,
  owner,
  selected,
  onChange,
  onPaper,
  help,
}: {
  active: boolean;
  owner: Picker;
  selected: PickHeader[];
  onChange: (jobs: PickHeader[]) => void;
  onPaper: () => void;
  help: string;
}) {
  const [search, setSearch] = useState({ term: '' });
  const requested = useVisiblePickRequest(active, search);
  const [result, setResult] = useState<PickJobsResponse>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    loadPickJobs(owner, requested.term, controller.signal).then(
      (list) => {
        if (!controller.signal.aborted) setResult(list);
      },
      () => {
        if (!controller.signal.aborted)
          setError('Released jobs could not be loaded. Try Search again or use Work Orders.');
      },
    );
    return () => controller.abort();
  }, [owner, requested]);
  const chosen = new Set(selected.map((job) => job.job_id));
  function toggle(job: PickHeader) {
    onChange(
      chosen.has(job.job_id)
        ? selected.filter((item) => item.job_id !== job.job_id)
        : [...selected, job],
    );
  }
  return (
    <>
      <h2>Choose released jobs</h2>
      <p id={help}>
        Check one or more jobs below, then choose <strong>Build pick sheet</strong>. Combine up to
        20 jobs for one trip through Stores and Paint. Use Work Orders for a paper list only.
      </p>
      <form
        className="pick-toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          setError('');
          setResult(undefined);
          setSearch({ term: String(new FormData(e.currentTarget).get('term') ?? '') });
        }}
      >
        <label>
          Job or assembly
          <input
            name="term"
            maxLength={128}
            autoComplete="off"
            placeholder="Scan or enter a number"
          />
        </label>
        <button className="workspace-button" type="submit">
          <Search size={16} />
          Search jobs
        </button>
        <span role="status">
          {selected.length} selected
          {selected.length === 20 && ' · Remove a job to choose another.'}
        </span>
      </form>
      {selected.length > 0 && (
        <div className="pick-chips">
          {selected.map((job) => (
            <button
              type="button"
              key={job.job_id}
              aria-label={'Remove ' + job.job_id}
              onClick={() => toggle(job)}
            >
              {job.job_id} · {job.part_number}
              <X size={14} />
            </button>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {!result && !error && <p role="status">Loading released jobs…</p>}
      {result && !result.dispatch_available && (
        <p>
          Released jobs are unavailable.{' '}
          <button type="button" className="workspace-button" onClick={onPaper}>
            Use Work Orders
          </button>
        </p>
      )}
      {result?.dispatch_available && !result.total && (
        <p role="status">No released jobs match. Check the number or use Work Orders.</p>
      )}
      {result && result.total > result.jobs.length && (
        <p>
          Showing the first {result.jobs.length} of {result.total} jobs. Search for a specific
          number to narrow the list.
        </p>
      )}
      {result && result.jobs.length > 0 && (
        <div className="pick-scroll" tabIndex={0} role="region" aria-label="Released jobs">
          <table>
            <thead>
              <tr>
                <th scope="col">Job</th>
                <th scope="col">Assembly</th>
                <th scope="col">Revision</th>
                <th scope="col">Quantity</th>
                <th scope="col">Required</th>
                <th scope="col">Labor</th>
              </tr>
            </thead>
            <tbody>
              {result.jobs.map((job) => (
                <tr key={job.job_id} data-selected={chosen.has(job.job_id)}>
                  <td>
                    <label className="pick-check">
                      <input
                        type="checkbox"
                        checked={chosen.has(job.job_id)}
                        onChange={() => toggle(job)}
                        disabled={!chosen.has(job.job_id) && selected.length >= 20}
                      />
                      {job.job_id}
                    </label>
                  </td>
                  <td>{job.part_number}</td>
                  <td>{job.revision || '—'}</td>
                  <td>{job.quantity}</td>
                  <td>{job.required_on || 'Undated'}</td>
                  <td>{job.completed_at ? 'Completed' : 'Open'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function PaperOrders({
  active,
  owner,
  access,
  tickets,
  onChange,
  help,
}: {
  active: boolean;
  owner: Picker;
  access: UserAccessResponse;
  tickets: PickTicket[];
  onChange: (next: PickTicket[]) => void;
  help: string;
}) {
  const [part, setPart] = useState('');
  const [error, setError] = useState('');
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const work_order = String(data.get('reference') ?? '').trim();
    const quantity = Number(data.get('quantity'));
    const part_number = part.trim().toUpperCase();
    if (
      !part_number ||
      !work_order ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > 999999
    ) {
      setError('Enter a reference, an assembly number and a whole quantity from 1 to 999999.');
      return;
    }
    if (tickets.some((ticket) => ticket.work_order.toUpperCase() === work_order.toUpperCase())) {
      setError('That Work Order reference is already on this sheet.');
      return;
    }
    onChange([...tickets, { work_order, part_number, quantity }]);
    setPart('');
    setError('');
    form.reset();
    form.querySelector('input')?.focus();
  }
  return (
    <>
      <h2>Use a printed Work Order</h2>
      <p id={help}>
        Enter the reference, assembly and quantity. Choose <strong>Add Work Order</strong>, then
        <strong> Build pick sheet</strong>. Check the current direct bill of materials against the
        revision on your paperwork. This route only prepares instructions.
      </p>
      <form className="pick-toolbar" onSubmit={add}>
        <label>
          Work Order reference
          <input name="reference" maxLength={256} autoComplete="off" required />
        </label>
        <label>
          Assembly number
          <input
            required
            maxLength={256}
            value={part}
            autoComplete="off"
            onChange={(e) => setPart(e.target.value)}
          />
        </label>
        <label>
          Build quantity
          <input
            name="quantity"
            className="pick-number"
            type="number"
            defaultValue="1"
            min={1}
            max={999999}
            required
          />
        </label>
        <button type="submit" className="workspace-button" disabled={tickets.length >= 20}>
          <Plus size={15} /> Add Work Order
        </button>
      </form>
      <details>
        <summary>Find an assembly in Inventory</summary>
        <InventoryPicker
          disabled={!active}
          label="Search by part"
          owner={access}
          onAccessLost={owner.onAccessLost}
          onPick={(item) => setPart(item.partno)}
        />
      </details>
      {error && <p role="alert">{error}</p>}
      <h3 aria-live="polite">Work Orders on this sheet · {tickets.length} of 20</h3>
      {tickets.length === 0 ? (
        <p>Add the first order above. Printing will leave stock and release status unchanged.</p>
      ) : (
        <div className="pick-chips">
          {tickets.map((ticket) => (
            <button
              type="button"
              key={ticket.work_order}
              aria-label={'Remove ' + ticket.work_order}
              onClick={() => onChange(tickets.filter((item) => item !== ticket))}
            >
              {ticket.work_order} · {ticket.part_number} × {ticket.quantity} <X size={14} />
            </button>
          ))}
        </div>
      )}
    </>
  );
}
