import { useState } from 'react';
import { ArrowLeft, Building2, Plus, Pencil, FilePlus2 } from 'lucide-react';
import { SalesNotice, SalesPager, SalesSearchBox } from '../SalesRegister';
import { pageSize, useSalesFilter, useSalesRead } from '../salesState';
import { salesCustomers, type SalesSession } from '../salesClient';
import type { SalesCustomerProfile, SalesCustomerSummary } from '../generated/types.gen';
import { ChooseDetails, type PickCustomer } from './ChooseDetails';
import { CustomerForm, type EditingCustomer } from './CustomerForm';
import { initialChoice, customerFields, matchingContacts, type CustomerFields } from './selection';
import './directory.css';

type Props = {
  seller: SalesSession;
  active: boolean;
  start?: (fields: CustomerFields) => void;
  pick?: PickCustomer;
};
const purposes = {
  main: 'Main',
  billing: 'Billing',
  shipping: 'Shipping',
  both: 'Billing and shipping',
};
function Source({ row }: { row: SalesCustomerSummary }) {
  return (
    <span className="customer-source">
      {row.origin === 'imported' ? 'Imported' : 'Created here'}
    </span>
  );
}
function Profile({ profile: p }: { profile: SalesCustomerProfile }) {
  const contacts = matchingContacts(p, '');
  const addresses = p.main_address
    ? [{ purpose: 'main' as const, label: 'Main address', address: p.main_address }, ...p.addresses]
    : p.addresses;
  return (
    <>
      <dl className="sales-facts">
        <div>
          <dt>Account number</dt>
          <dd>{p.account_number || 'Missing'}</dd>
        </div>
        <div>
          <dt>Payment terms</dt>
          <dd>{p.terms || '—'}</dd>
        </div>
        <div>
          <dt>Ship via</dt>
          <dd>{p.ship_via || '—'}</dd>
        </div>
      </dl>
      <div className="customer-profile">
        <section aria-label="Contacts">
          <h3>Contacts · {contacts.length}</h3>
          {contacts.map((c, i) => (
            <div className="customer-entry" key={i}>
              <strong>{c.name}</strong>
              {c.role && <small>{c.role}</small>}
              {c.email && <p>{c.email}</p>}
              {c.phone && <p>{c.phone}</p>}
              {c.fax && <p>Fax · {c.fax}</p>}
            </div>
          ))}
          {!contacts.length && <p>No contacts saved.</p>}
        </section>
        <section aria-label="Addresses">
          <h3>Addresses · {addresses.length}</h3>
          {addresses.map((a, i) => (
            <div className="customer-entry" key={i}>
              <strong>{a.label}</strong>
              <small>{purposes[a.purpose]}</small>
              <p>{a.address}</p>
            </div>
          ))}
          {!addresses.length && <p>No addresses saved.</p>}
        </section>
      </div>
      {p.changed_at && (
        <p className="sales-description">
          Last saved in Companion by {p.changed_by} · {new Date(p.changed_at).toLocaleString()} ·
          Revision {p.revision}
        </p>
      )}
    </>
  );
}

export function SalesDirectory({ seller, active, start, pick }: Props) {
  const [search, setSearch] = useState(
    pick?.document.account_number || pick?.document.customer || '',
  );
  const [offset, setOffset] = useState(0);
  const [selected, open] = useState<string>();
  const [editing, edit] = useState<EditingCustomer>();
  const [notice, tell] = useState('');
  const query = useSalesFilter(search);
  const { data, error, retry } = useSalesRead(
    active && (!!selected || query !== undefined),
    seller,
    salesCustomers,
    selected ? { customer_id: selected } : { query, offset, limit: pageSize },
  );
  const p = data?.detail;
  function change(text: string) {
    setSearch(text);
    setOffset(0);
    tell('');
  }
  function back() {
    open(undefined);
    tell('');
  }
  return (
    <section
      className={'customer-book ' + (pick ? 'sales-modal customer-dialog' : 'sales-section')}
      aria-label="Customer address book"
    >
      <div className="sales-tools">
        {selected ? (
          <button className="settings-button" type="button" onClick={back}>
            <ArrowLeft size={15} />
            Back to customers
          </button>
        ) : (
          <>
            <SalesSearchBox
              placeholder="Account, customer, contact or address"
              value={search}
              change={change}
            />
            {data && <SalesPager total={data.total} offset={offset} change={setOffset} />}
          </>
        )}
        {data && !selected && (
          <button
            type="button"
            className="settings-button sales-push"
            onClick={() => edit({ generation: data.generation_id, next: data.next_account })}
          >
            <Plus size={16} />
            New customer
          </button>
        )}
        {data && p && !p.warning && (
          <>
            <button
              type="button"
              className="settings-button sales-push"
              onClick={() =>
                edit({ profile: p, generation: data.generation_id, next: data.next_account })
              }
            >
              <Pencil size={15} />
              Edit customer
            </button>
            {start && (
              <button
                type="button"
                className="workspace-primary"
                onClick={() => start(customerFields(p, initialChoice(p)))}
              >
                <FilePlus2 size={16} />
                Start order
              </button>
            )}
          </>
        )}
      </div>
      <div className="sales-scroll customer-content">
        {notice && (
          <p role="status" className="sales-success">
            {notice}
          </p>
        )}
        {!data ? (
          <SalesNotice error={error} retry={retry} />
        ) : p ? (
          <div className="customer-details">
            <div className="customer-id">
              <Building2 size={22} />
              <h2>{p.customer || 'Unnamed customer'}</h2>
              <span>{p.account_number}</span>
              <Source row={p} />
            </div>
            {p.warning && (
              <p className="sales-caution" role="alert">
                {p.warning}
              </p>
            )}
            {pick && !p.warning ? (
              <ChooseDetails
                key={p.customer_id + '/' + p.revision + '/' + data.generation_id}
                profile={p}
                pick={pick}
              />
            ) : (
              <Profile profile={p} />
            )}
          </div>
        ) : (
          <>
            <p className="sales-description">
              {data.import_available
                ? 'Imported customers and accounts created here. Imported details are read only.'
                : 'Only accounts created here are available. A new capture with the customer address book is needed for imported addresses.'}
            </p>
            {!data.items.length ? (
              <SalesNotice
                empty={search ? 'No customers match your search.' : 'No customers to show.'}
                reset={search ? () => change('') : undefined}
              />
            ) : (
              <div
                className="sales-table-wrap"
                role="region"
                aria-label="Customer list"
                tabIndex={0}
              >
                <table className="workspace-data sales-table">
                  <thead>
                    <tr>
                      <th scope="col">Customer</th>
                      <th scope="col">Account</th>
                      <th scope="col">Contacts</th>
                      <th scope="col">Addresses</th>
                      <th scope="col">Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((row) => (
                      <tr key={row.customer_id}>
                        <th scope="row">
                          <button
                            className="workspace-part-number"
                            type="button"
                            onClick={() => {
                              tell('');
                              open(row.customer_id);
                            }}
                          >
                            {row.customer || 'Unnamed customer'}
                          </button>
                          {row.warning && <small className="sales-caution">Needs review</small>}
                        </th>
                        <td>{row.account_number || '—'}</td>
                        <td>{row.contact_count}</td>
                        <td>{row.address_count}</td>
                        <td>
                          <Source row={row} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
      {editing && (
        <CustomerForm
          editing={editing}
          seller={seller}
          active={active}
          close={() => edit(undefined)}
          saved={(id) => {
            edit(undefined);
            tell('Customer saved.');
            open(id);
            retry();
          }}
        />
      )}
    </section>
  );
}
