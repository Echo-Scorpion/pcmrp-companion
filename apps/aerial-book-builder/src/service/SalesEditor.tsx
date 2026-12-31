import { useSessionWork } from './sessionWork';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import Big from 'big.js';
import { ArrowLeft, Plus, Search, Trash2 } from 'lucide-react';
import { LookupDialog } from './LookupDialog';
import type {
  SalesDelivery,
  SalesDetail,
  SalesDocument,
  SalesItem,
  SalesSourcePart,
} from './generated/types.gen';
import { salesParts, type SalesSession } from './salesClient';
import {
  balanceOf,
  emptyDelivery,
  emptyLine,
  emptyOrder,
  estimate,
  pageSize,
  positive,
  useSalesFilter,
  useSalesRead,
  salesIssue,
  type SalesIssue,
  type Propose,
} from './salesState';
import { SalesNotice, SalesPager, SalesSearchBox } from './SalesRegister';
import { SalesDirectory } from './salesDirectory/Directory';
import type { Choice, CustomerFields } from './salesDirectory/selection';
import { SalesTotals } from './SalesReview';

type Field = (name: string) => {
  name: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
};

function focusField(form: HTMLFormElement | null, name: string) {
  const field = form?.elements.namedItem(name);
  if (field instanceof HTMLElement) field.focus();
}

function SalesPartPicker({
  active,
  seller,
  initial,
  choose,
  close,
}: {
  active: boolean;
  seller: SalesSession;
  initial: string;
  choose: (part: SalesSourcePart) => void;
  close: () => void;
}) {
  const [search, setSearch] = useState(initial);
  const [offset, setOffset] = useState(0);
  const query = useSalesFilter(search);
  const { data, error, retry } = useSalesRead(active && query !== undefined, seller, salesParts, {
    query,
    offset,
    limit: pageSize,
  });
  return (
    <LookupDialog title="Select a pc/MRP part" active={active} onClose={close}>
      <div className="sales-modal">
        <div className="sales-actions">
          <SalesSearchBox
            value={search}
            change={(text) => {
              setOffset(0);
              setSearch(text);
            }}
            placeholder="Part number or description"
          />
          {data && <SalesPager total={data.total} offset={offset} change={setOffset} />}
        </div>
        {!data ? (
          <SalesNotice error={error} retry={retry} />
        ) : !data.items.length ? (
          <SalesNotice
            empty={
              offset ? 'Return to the first page to see the current results.' : 'No matching parts.'
            }
            reset={
              search
                ? () => {
                    setSearch('');
                    setOffset(0);
                  }
                : undefined
            }
          />
        ) : (
          <div className="sales-table-wrap" role="region" tabIndex={0} aria-label="Matching parts">
            <table className="workspace-data sales-table">
              <thead>
                <tr>
                  <th scope="col">Part</th>
                  <th scope="col">Description</th>
                  <th scope="col">Stock unit</th>
                  <th scope="col">Classification</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((part) => (
                  <tr key={part.part_number}>
                    <th scope="row">
                      <button
                        type="button"
                        className="workspace-part-number"
                        onClick={() => choose(part)}
                      >
                        {part.part_number}
                      </button>
                    </th>
                    <td>{part.description || '—'}</td>
                    <td>{part.unit || 'Unknown'}</td>
                    <td>
                      {part.backlog
                        ? 'Part · Aerial backlog'
                        : part.part_assy === 'A'
                          ? 'Assembly'
                          : part.part_assy === 'P'
                            ? 'Part'
                            : 'Unknown'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </LookupDialog>
  );
}

function Dates({
  value,
  update,
  field,
}: {
  value: SalesDelivery;
  update: (edits: Partial<SalesDelivery>) => void;
  field: Field;
}) {
  return (
    <>
      <label>
        Requested
        <input
          {...field('requested_on')}
          type="date"
          value={value.requested_on ?? ''}
          onChange={(e) => update({ requested_on: e.target.value || null })}
        />
      </label>
      <label>
        Promised
        <input
          {...field('promised_on')}
          type="date"
          value={value.promised_on ?? ''}
          onChange={(e) => update({ promised_on: e.target.value || null })}
        />
      </label>
      <label>
        Required
        <input
          {...field('required_on')}
          type="date"
          value={value.required_on ?? ''}
          onChange={(e) => update({ required_on: e.target.value || null })}
        />
      </label>
    </>
  );
}

function Schedule({
  line,
  update,
  original,
  field,
}: {
  line: SalesItem;
  update: (edits: Partial<SalesItem>) => void;
  original?: SalesDetail;
  field: Field;
}) {
  const free =
    positive(line.quantity) && line.releases.every((r) => positive(r.quantity))
      ? line.releases.reduce((qty, r) => qty.minus(r.quantity), Big(line.quantity))
      : undefined;
  return (
    <section className="sales-schedule">
      <div className="sales-actions">
        <h3>Blanket releases</h3>
        {free && (
          <span className={free.lt(0) ? 'sales-caution' : ''}>
            {free.abs().toFixed()} {line.unit} {free.lt(0) ? 'over the limit' : 'unreleased'}
          </span>
        )}
        <button
          type="button"
          className="settings-button"
          disabled={line.releases.length >= 100}
          onClick={() => update({ releases: [...line.releases, emptyDelivery()] })}
        >
          <Plus size={15} /> Add release
        </button>
      </div>
      {!line.releases.length && (
        <small>This allowance creates no firm demand until you schedule a release.</small>
      )}
      {line.releases.map((release, index) => {
        const fulfilled = original && balanceOf(original, release)?.fulfilled;
        const releaseField = (name: string) => field('releases.' + index + '.' + name);
        function edit(patch: Partial<SalesDelivery>) {
          update({ releases: line.releases.map((r, i) => (i === index ? { ...r, ...patch } : r)) });
        }
        return (
          <fieldset className="sales-fields sales-release" key={release.line_id ?? index}>
            <legend>
              Release {index + 1}
              {fulfilled && fulfilled !== '0' && ' · ' + fulfilled + ' fulfilled'}
            </legend>
            <label>
              Release quantity
              <input
                {...releaseField('quantity')}
                autoFocus={!release.line_id}
                inputMode="decimal"
                required
                maxLength={19}
                value={release.quantity}
                onChange={(e) => edit({ quantity: e.target.value })}
              />
            </label>
            <Dates value={release} update={edit} field={releaseField} />
            <button
              type="button"
              className="settings-button"
              disabled={!!fulfilled && fulfilled !== '0'}
              onClick={() => update({ releases: line.releases.filter((_, i) => i !== index) })}
            >
              <Trash2 size={14} /> Remove release
            </button>
          </fieldset>
        );
      })}
    </section>
  );
}

function LineEditor({
  index,
  line,
  update,
  field,
  find,
  original,
  remove,
}: {
  index: number;
  line: SalesItem;
  update: (edits: Partial<SalesItem>) => void;
  field: Field;
  find: () => void;
  original?: SalesDetail;
  remove?: () => void;
}) {
  const fixed = !!line.line_id && !!original && original.order.status !== 'draft';
  const delivered = original && balanceOf(original, line)?.fulfilled;
  const partId = useId();
  return (
    <fieldset className="sales-item">
      <legend>
        Line {index + 1}
        {delivered && delivered !== '0' && ' · ' + delivered + ' fulfilled'}
      </legend>
      <div className="sales-fields">
        <div className="sales-double sales-part">
          <label htmlFor={partId}>Part number</label>
          <span className="sales-joined">
            <input
              id={partId}
              {...field('part_number')}
              autoFocus={index > 0 && !line.line_id}
              required
              maxLength={256}
              readOnly={fixed}
              value={line.part_number}
              onChange={(e) => update({ part_number: e.target.value.toUpperCase() })}
            />
            {!fixed && (
              <button type="button" className="settings-button" onClick={find}>
                <Search size={15} /> Find
              </button>
            )}
          </span>
        </div>
        <label className="sales-double">
          Description
          <input
            maxLength={256}
            value={line.description}
            onChange={(e) => update({ description: e.target.value })}
          />
        </label>
        <label>
          Serial
          <input
            {...field('serial')}
            readOnly={fixed}
            maxLength={256}
            value={line.serial}
            onChange={(e) => update({ serial: e.target.value })}
          />
        </label>
        <label>
          {line.blanket ? 'Blanket quantity' : 'Quantity'}
          <input
            {...field('quantity')}
            required
            maxLength={19}
            inputMode="decimal"
            value={line.quantity}
            onChange={(e) => update({ quantity: e.target.value })}
          />
        </label>
        <label>
          Stock unit
          <input
            {...field('unit')}
            readOnly={fixed}
            maxLength={32}
            value={line.unit}
            onChange={(e) => update({ unit: e.target.value.toUpperCase() })}
          />
        </label>
        <label>
          Unit price
          <input
            {...field('unit_price')}
            inputMode="decimal"
            maxLength={19}
            value={line.unit_price ?? ''}
            placeholder="Unknown"
            onChange={(e) => update({ unit_price: e.target.value || null })}
          />
        </label>
        <label>
          Discount %
          <input
            {...field('discount_pct')}
            inputMode="decimal"
            required
            maxLength={6}
            value={line.discount_pct}
            onChange={(e) => update({ discount_pct: e.target.value })}
          />
        </label>
        <label>
          Tax %
          <input
            {...field('tax_pct')}
            inputMode="decimal"
            maxLength={8}
            value={line.tax_pct ?? ''}
            placeholder="Unknown"
            onChange={(e) => update({ tax_pct: e.target.value || null })}
          />
        </label>
        <label className="sales-check">
          <input
            type="checkbox"
            checked={line.blanket}
            disabled={fixed || !!line.releases.length}
            onChange={(e) => update({ blanket: e.target.checked })}
          />{' '}
          Blanket line
        </label>
        {!line.blanket && <Dates value={line} update={update} field={field} />}
        <label className="sales-wide">
          Line comments
          <textarea
            rows={2}
            maxLength={1024}
            value={line.comments}
            onChange={(e) => update({ comments: e.target.value })}
          />
        </label>
      </div>
      {line.blanket && <Schedule line={line} update={update} original={original} field={field} />}
      {remove && (
        <button
          type="button"
          className="settings-button"
          disabled={!!delivered && delivered !== '0'}
          onClick={remove}
        >
          <Trash2 size={14} /> Remove line {index + 1}
        </button>
      )}
    </fieldset>
  );
}

export default function SalesEditor({
  active,
  customer,
  seller,
  original,
  propose,
  back,
}: {
  active: boolean;
  seller: SalesSession;
  original?: SalesDetail;
  customer?: CustomerFields;
  propose: Propose;
  back: () => void;
}) {
  const [initial] = useState<SalesDocument>(() => original?.document ?? emptyOrder());
  const [doc, setDoc] = useState(() =>
    customer && !original ? { ...initial, ...customer } : initial,
  );
  const [pickField, setPickField] = useState<keyof Choice | 'customer'>();
  const [lookup, setLookup] = useState<number>();
  const [discard, setDiscard] = useState(false);
  const dirty = doc !== initial && JSON.stringify(doc) !== JSON.stringify(initial);
  const [error, setError] = useState<SalesIssue>();
  const form = useRef<HTMLFormElement>(null);
  const errorId = useId();
  const field: Field = (name) =>
    error?.field === name ? { name, 'aria-invalid': true, 'aria-describedby': errorId } : { name };
  useEffect(() => {
    if (error && active) focusField(form.current, error.field);
  }, [error, active]);
  useSessionWork('sales', dirty ? 'draft' : null);
  const amendment = !!original && original.order.status !== 'draft';
  const missing = !amendment && !error && salesIssue(doc, true, original);
  const delivered = original?.document.lines.some(
    (line) => balanceOf(original, line)?.fulfilled !== '0',
  );
  function update(patch: Partial<SalesDocument>) {
    setDoc({ ...doc, ...patch });
    setError(undefined);
  }
  function lineEdit(index: number, patch: Partial<SalesItem>) {
    update({ lines: doc.lines.map((line, i) => (i === index ? { ...line, ...patch } : line)) });
  }
  function review(event: FormEvent) {
    event.preventDefault();
    const invalid = salesIssue(doc, amendment, original);
    if (invalid) {
      setError(invalid);
      return;
    }
    propose({
      action: amendment ? 'amend' : 'save',
      order: original?.order,
      document: doc,
      generation: amendment ? (original?.generation_id ?? null) : null,
    });
  }
  return (
    <form className="sales-section" ref={form} onSubmit={review}>
      <div className="sales-tools">
        <button
          type="button"
          className="settings-button"
          onClick={() => (dirty ? setDiscard(true) : back())}
        >
          <ArrowLeft size={15} /> Back
        </button>
        <h2>
          {amendment ? 'Amend order' : original ? 'Edit draft' : 'New draft'}{' '}
          {original?.order.order_number}
        </h2>
        {original && <span>Rev {original.order.revision}</span>}
        <button type="submit" className="workspace-primary sales-push" disabled={!dirty}>
          {amendment ? 'Review amendment' : 'Review draft'}
        </button>
      </div>
      {error && (
        <p id={errorId} role="alert" className="sales-warning">
          {error.message}
        </p>
      )}
      <div className="sales-scroll">
        <p className="sales-description">
          {amendment
            ? 'Keep existing part numbers, serials and stock units. Use a new line for a different part.'
            : 'Save a draft with the order date, part number and quantity. Only a supervisor can confirm it.'}
        </p>
        {missing && (
          <div className="sales-next-field">
            <span>
              <strong>Before confirmation</strong> · {missing.message}
            </span>
            <button
              type="button"
              className="settings-button"
              onClick={() => focusField(form.current, missing.field)}
            >
              Go to field
            </button>
          </div>
        )}
        {delivered && (
          <p className="sales-description">
            Fulfillment is already recorded. The order date, account, customer PO and currency are
            fixed. Keep the quantities already fulfilled.
          </p>
        )}
        <fieldset className="sales-fields sales-item">
          <legend>Customer and delivery</legend>
          <div className="sales-actions sales-wide customer-find">
            <button
              type="button"
              className="settings-button"
              onClick={() => setPickField('customer')}
            >
              <Search size={16} />
              Find customer
            </button>
            {doc.account_number.trim() &&
              (
                [
                  ['contact', 'Find contact'],
                  ['bill_to', 'Find billing address'],
                  ['ship_to', 'Find shipping address'],
                ] as const
              ).map(([key, title]) => (
                <button
                  type="button"
                  key={key}
                  className="settings-button"
                  onClick={() => setPickField(key)}
                >
                  <Search size={14} />
                  {title}
                </button>
              ))}
          </div>
          {pickField && (
            <LookupDialog
              active={active}
              title="Choose a customer"
              onClose={() => setPickField(undefined)}
            >
              <SalesDirectory
                seller={seller}
                active={active}
                pick={{
                  document: doc,
                  delivered: !!delivered,
                  only: pickField === 'customer' ? undefined : pickField,
                  apply: (next) => {
                    setDoc(next);
                    setError(undefined);
                    setPickField(undefined);
                  },
                }}
              />
            </LookupDialog>
          )}
          <label>
            Order date
            <input
              {...field('ordered_on')}
              type="date"
              readOnly={delivered}
              value={doc.ordered_on}
              required
              onChange={(e) => update({ ordered_on: e.target.value })}
            />
          </label>
          <label>
            Account number
            <input
              {...field('account_number')}
              autoFocus={!original}
              readOnly={delivered}
              maxLength={256}
              value={doc.account_number}
              onChange={(e) => update({ account_number: e.target.value })}
            />
          </label>
          <label className="sales-double">
            Customer
            <input
              {...field('customer')}
              maxLength={256}
              value={doc.customer}
              onChange={(e) => update({ customer: e.target.value })}
            />
          </label>
          <label>
            Customer PO
            <input
              {...field('customer_po')}
              readOnly={delivered}
              maxLength={256}
              value={doc.customer_po}
              onChange={(e) => update({ customer_po: e.target.value })}
            />
          </label>
          <label>
            Contact
            <input
              maxLength={256}
              value={doc.contact}
              onChange={(e) => update({ contact: e.target.value })}
            />
          </label>
          <label>
            Ship via
            <input
              maxLength={256}
              value={doc.ship_via}
              onChange={(e) => update({ ship_via: e.target.value })}
            />
          </label>
          <label>
            Payment terms
            <input
              {...field('terms')}
              maxLength={256}
              value={doc.terms}
              onChange={(e) => update({ terms: e.target.value })}
            />
          </label>
          <label>
            Currency
            <input
              {...field('currency')}
              readOnly={delivered}
              maxLength={3}
              placeholder="e.g. USD"
              value={doc.currency ?? ''}
              onChange={(e) => update({ currency: e.target.value.toUpperCase() || null })}
            />
          </label>
          <div className="sales-addresses sales-wide">
            <label>
              Bill to
              <textarea
                {...field('bill_to')}
                rows={3}
                maxLength={1024}
                value={doc.bill_to}
                onChange={(e) => update({ bill_to: e.target.value })}
              />
            </label>
            <label>
              Ship to
              <textarea
                {...field('ship_to')}
                rows={3}
                maxLength={1024}
                value={doc.ship_to}
                onChange={(e) => update({ ship_to: e.target.value })}
              />
            </label>
            <label>
              Order comments
              <textarea
                rows={3}
                maxLength={1024}
                value={doc.comments}
                onChange={(e) => update({ comments: e.target.value })}
              />
            </label>
          </div>
        </fieldset>
        <p className="sales-description">
          Requested is the customer’s date. Promised is your commitment. Required is the planning
          date. Each blanket release has its own dates.
        </p>
        {doc.lines.map((line, index) => (
          <LineEditor
            key={line.line_id ?? index}
            original={original}
            index={index}
            line={line}
            field={(name) => field('lines.' + index + '.' + name)}
            find={() => setLookup(index)}
            update={(patch) => lineEdit(index, patch)}
            remove={
              doc.lines.length > 1
                ? () => update({ lines: doc.lines.filter((_, i) => i !== index) })
                : undefined
            }
          />
        ))}
        <button
          type="button"
          className="settings-button"
          disabled={doc.lines.length >= 100}
          onClick={() => update({ lines: [...doc.lines, emptyLine()] })}
        >
          <Plus size={15} /> Add line
        </button>
        <SalesTotals totals={estimate(doc)} currency={doc.currency} />
        <small>
          Estimates include full blanket quantities. Only their scheduled releases become firm.
        </small>
      </div>
      {lookup !== undefined && (
        <SalesPartPicker
          active={active}
          seller={seller}
          initial={doc.lines[lookup].part_number}
          close={() => setLookup(undefined)}
          choose={(part) => {
            lineEdit(lookup, {
              part_number: part.part_number,
              description: part.description,
              unit: part.unit,
            });
            setLookup(undefined);
          }}
        />
      )}
      {discard && (
        <LookupDialog
          active={active}
          title="Discard unsaved changes?"
          closeLabel="Keep editing"
          onClose={() => setDiscard(false)}
        >
          <div className="sales-modal">
            <p>Your last saved revision will remain available.</p>
            <div className="sales-actions">
              <button type="button" className="settings-button" onClick={() => setDiscard(false)}>
                Keep editing
              </button>
              <button type="button" className="workspace-primary" onClick={back}>
                Discard changes
              </button>
            </div>
          </div>
        </LookupDialog>
      )}
    </form>
  );
}
