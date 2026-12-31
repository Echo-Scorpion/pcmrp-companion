import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { LookupDialog } from '../LookupDialog';
import { useSessionWork, useWorkConfirmation } from '../sessionWork';
import { SalesFailure, saveCustomer, type SalesSession } from '../salesClient';
import { problem } from '../salesState';
import type {
  SalesCustomerAddress,
  SalesCustomerContact,
  SalesCustomerProfile,
  SaveSalesCustomer,
} from '../generated/types.gen';

export type EditingCustomer = { profile?: SalesCustomerProfile; next: string; generation: string };
type Props = {
  seller: SalesSession;
  active: boolean;
  editing: EditingCustomer;
  close: () => void;
  saved: (id: string) => void;
};
const labels = { name: 'Contact name', role: 'Role', phone: 'Phone', email: 'Email', fax: 'Fax' };
const contact: SalesCustomerContact = { name: '', role: '', phone: '', email: '', fax: '' };
const place: SalesCustomerAddress = { label: '', purpose: 'both', address: '' };

function payload(
  seller: SalesSession,
  { profile: p, next, generation }: EditingCustomer,
): SaveSalesCustomer {
  const header =
    p?.origin === 'imported'
      ? null
      : {
          account_number: p?.account_number ?? next,
          customer: p?.customer ?? '',
          terms: p?.terms ?? '',
          ship_via: p?.ship_via ?? '',
        };
  return {
    header,
    expected_context: seller.context,
    expected_generation: generation,
    customer_id: p?.customer_id ?? null,
    expected_revision: p?.revision ?? '0',
    contacts: p?.contacts ?? [],
    addresses: p?.addresses ?? [],
  };
}
const norm = (value: string) => value.trim().toUpperCase().replace(/\s+/g, ' ');
function validate({ header, addresses, contacts }: SaveSalesCustomer) {
  if (header && (!header.customer.trim() || !header.account_number.trim()))
    return 'Enter the customer name and account number.';
  if (contacts.some((person) => !person.name.trim())) return 'Enter a name for each contact.';
  if (addresses.some((row) => !row.label.trim() || !row.address.trim()))
    return 'Enter a label and street or mailing address for each location.';
  if (new Set(addresses.map((row) => norm(row.label))).size !== addresses.length)
    return 'Use a different label for each location.';
  if (
    new Set(
      contacts.map((row) =>
        Object.keys(labels)
          .map((k) => norm(row[k as keyof SalesCustomerContact]))
          .join('\n'),
      ),
    ).size !== contacts.length
  )
    return 'Remove the duplicate contact.';
}

export function CustomerForm({ seller, active, editing, close, saved }: Props) {
  const p = editing.profile;
  const [initial] = useState(() => payload(seller, editing));
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [uncertain, hold] = useState(false);
  const [error, show] = useState('');
  const call = useRef<AbortController | null>(null);
  const acknowledge = useWorkConfirmation();
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const lock = busy || uncertain;
  useSessionWork('sales', lock ? 'pending' : dirty ? 'draft' : null);
  useLayoutEffect(() => () => call.current?.abort(), []);
  function cancel() {
    if (busy) return;
    if (dirty) setConfirm(true);
    else close();
  }
  function update(patch: Partial<SaveSalesCustomer>) {
    show('');
    setConfirm(false);
    setDraft({ ...draft, ...patch });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!active || call.current || !dirty || confirm) return;
    const issue = validate(draft);
    if (issue) {
      show(issue);
      return;
    }
    const ctl = new AbortController();
    call.current = ctl;
    setBusy(true);
    show('');
    try {
      const receipt = await saveCustomer(seller, draft, ctl.signal);
      if (!ctl.signal.aborted) {
        acknowledge?.('sales');
        saved(receipt.customer_id);
      }
    } catch (error) {
      if (!ctl.signal.aborted) {
        hold(error instanceof SalesFailure && error.uncertain);
        show(problem(error));
      }
    } finally {
      if (!ctl.signal.aborted) setBusy(false);
      call.current = null;
    }
  }
  const { header, contacts, addresses } = draft;
  return (
    <LookupDialog
      title={p ? 'Customer details' : 'New customer'}
      active={active}
      onClose={cancel}
      closeLabel="Close customer editor"
    >
      <form className="sales-modal customer-form" onSubmit={save} autoComplete="off">
        <fieldset disabled={lock} className="customer-edit">
          {header ? (
            <div className="customer-grid">
              {(
                [
                  ['account_number', 'Account number'],
                  ['customer', 'Customer name'],
                  ['terms', 'Payment terms'],
                  ['ship_via', 'Ship via'],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input
                    required={key === 'account_number' || key === 'customer'}
                    readOnly={!!p && (key === 'account_number' || !seller.supervisor)}
                    maxLength={256}
                    value={header[key]}
                    onChange={(e) => update({ header: { ...header, [key]: e.target.value } })}
                  />
                </label>
              ))}
            </div>
          ) : (
            <div>
              <h3>
                {p?.customer} · {p?.account_number}
              </h3>
              <p>Imported details are read only. These additions stay in Companion.</p>
            </div>
          )}
          {p && !seller.supervisor && (
            <p>A Sales supervisor can change previously saved details.</p>
          )}
          <div className="sales-actions">
            <h3>Contacts</h3>
            <button
              className="settings-button"
              type="button"
              disabled={contacts.length >= 50}
              onClick={() => update({ contacts: [...contacts, contact] })}
            >
              <Plus size={15} />
              Add contact
            </button>
          </div>
          {contacts.map((value, index) => {
            const locked = !seller.supervisor && index < initial.contacts.length;
            return (
              <fieldset className="customer-grid" key={index} disabled={locked}>
                <legend>Contact {index + 1}</legend>
                {(Object.keys(labels) as (keyof SalesCustomerContact)[]).map((key) => (
                  <label key={key}>
                    {labels[key]}
                    <input
                      value={value[key]}
                      type={key === 'email' ? 'email' : 'text'}
                      required={key === 'name'}
                      maxLength={256}
                      onChange={(e) =>
                        update({
                          contacts: contacts.map((item, i) =>
                            i === index ? { ...value, [key]: e.target.value } : item,
                          ),
                        })
                      }
                    />
                  </label>
                ))}
                {!locked && (
                  <button
                    type="button"
                    className="settings-button"
                    onClick={() => update({ contacts: contacts.filter((_, i) => i !== index) })}
                  >
                    <Trash2 size={15} />
                    Remove contact {index + 1}
                  </button>
                )}
              </fieldset>
            );
          })}
          <div className="sales-actions">
            <h3>Addresses</h3>
            <button
              className="settings-button"
              type="button"
              disabled={addresses.length >= 50}
              onClick={() => update({ addresses: [...addresses, place] })}
            >
              <Plus size={15} />
              Add address
            </button>
          </div>
          {addresses.map((value, index) => {
            const locked = !seller.supervisor && index < initial.addresses.length;
            const edit = (fields: Partial<SalesCustomerAddress>) =>
              update({
                addresses: addresses.map((item, i) =>
                  i === index ? { ...value, ...fields } : item,
                ),
              });
            return (
              <fieldset className="customer-grid" key={index} disabled={locked}>
                <legend>Location {index + 1}</legend>
                <label>
                  Address label
                  <input
                    maxLength={256}
                    required
                    value={value.label}
                    onChange={(e) => edit({ label: e.target.value })}
                    placeholder="East dock"
                  />
                </label>
                <label>
                  Address type
                  <select
                    value={value.purpose}
                    onChange={(e) =>
                      edit({ purpose: e.target.value as SalesCustomerAddress['purpose'] })
                    }
                  >
                    <option value="both">Billing and shipping</option>
                    <option value="billing">Billing</option>
                    <option value="shipping">Shipping</option>
                    <option value="main">Main</option>
                  </select>
                </label>
                <label className="customer-full">
                  Address
                  <textarea
                    rows={3}
                    value={value.address}
                    maxLength={1024}
                    required
                    onChange={(e) => edit({ address: e.target.value })}
                  />
                </label>
                {!locked && (
                  <button
                    type="button"
                    className="settings-button"
                    onClick={() => update({ addresses: addresses.filter((_, i) => i !== index) })}
                  >
                    <Trash2 size={15} />
                    Remove address {index + 1}
                  </button>
                )}
              </fieldset>
            );
          })}
        </fieldset>
        <div className="customer-edit-actions">
          {error && (
            <p role="alert" className="sales-caution">
              {error}
            </p>
          )}
          {confirm ? (
            <div className="sales-actions">
              <strong>
                {uncertain
                  ? 'This request may have saved. Check the customer before making another change.'
                  : 'Discard the unsaved customer details?'}
              </strong>
              <button type="button" className="settings-button" onClick={() => setConfirm(false)}>
                Keep editing
              </button>
              <button type="button" className="settings-button" onClick={close}>
                {uncertain ? 'Close and check' : 'Discard changes'}
              </button>
            </div>
          ) : (
            <div className="sales-actions">
              <button type="button" className="settings-button" disabled={busy} onClick={cancel}>
                Cancel
              </button>
              <button type="submit" className="workspace-primary" disabled={busy || !dirty}>
                {busy ? 'Saving…' : uncertain ? 'Retry save' : 'Save customer'}
              </button>
            </div>
          )}
        </div>
      </form>
    </LookupDialog>
  );
}
