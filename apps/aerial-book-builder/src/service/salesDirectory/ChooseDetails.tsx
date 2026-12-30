import { useState } from 'react';
import { Check, Search } from 'lucide-react';
import type { SalesCustomerProfile, SalesDocument } from '../generated/types.gen';
import {
  applyChoice,
  customerFields,
  initialChoice,
  contactText,
  matchingAddress,
  matchingContacts,
  type Choice,
} from './selection';
export type PickCustomer = {
  document: SalesDocument;
  delivered: boolean;
  only?: keyof Choice;
  apply: (doc: SalesDocument) => void;
};
const labels: Record<keyof Choice, string> = {
  contact: 'Contact',
  bill_to: 'Bill to',
  ship_to: 'Ship to',
};
type Option = { title: string; description: string; value: string };

function ChooseValue({
  label,
  search,
  setSearch,
  options,
  value,
  select,
}: {
  label: string;
  search: string;
  setSearch: (s: string) => void;
  options: Option[];
  value: string;
  select: (value: string) => void;
}) {
  const prompt =
    label === 'Contact'
      ? 'Find a contact'
      : label === 'Bill to'
        ? 'Find a billing address'
        : 'Find a shipping address';
  return (
    <section className="customer-options" aria-label={label}>
      <h3>{label}</h3>
      <label className="sales-search">
        <Search size={16} />
        <input
          aria-label={prompt}
          type="search"
          placeholder={prompt}
          maxLength={256}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
          }}
        />
      </label>
      <div className="customer-values">
        {options.map((option, index) => (
          <button
            type="button"
            key={index}
            aria-label={option.title}
            aria-pressed={option.value === value}
            onClick={() => select(option.value)}
          >
            <strong>
              {option.title}
              {option.value === value && <Check size={16} aria-hidden />}
            </strong>
            <span>{option.description}</span>
          </button>
        ))}
        {!options.length && <p role="status">{search ? 'No matches' : 'No saved options'}</p>}
      </div>
      {value && !options.some((item) => item.value === value) && <p>Selected · {value}</p>}
      {!value && options.length > 0 && <p>Choose one or leave blank.</p>}
    </section>
  );
}

export function ChooseDetails({
  profile,
  pick,
}: {
  profile: SalesCustomerProfile;
  pick: PickCustomer;
}) {
  const [choice, setChoice] = useState(() => initialChoice(profile));
  const [search, setSearch] = useState<Choice>({ contact: '', bill_to: '', ship_to: '' });
  const [checked, review] = useState(false);
  const fields = customerFields(profile, choice);
  const { document: doc, only } = pick;
  const same =
    doc.account_number.trim().toUpperCase() === profile.account_number.trim().toUpperCase();
  const partial = same ? only : undefined;
  const updated = applyChoice(doc, profile, choice, pick.delivered);
  const proposed = partial ? { ...doc, [partial]: choice[partial] } : updated;
  const keys = Object.keys(fields) as (keyof typeof fields)[];
  const replacing = proposed ? keys.filter((k) => doc[k].trim() && doc[k] !== proposed[k]) : [];
  const visible: (keyof Choice)[] = partial ? [partial] : ['contact', 'bill_to', 'ship_to'];
  if (!updated || !proposed)
    return <p role="alert">An order with fulfillment must keep its original account.</p>;
  return (
    <>
      <div className={'customer-choices' + (partial ? ' single' : '')}>
        {visible.map((key) => {
          const term = search[key];
          const options =
            key === 'contact'
              ? matchingContacts(profile, term).map((person) => ({
                  title: person.name,
                  description: [
                    person.role,
                    person.email,
                    person.phone,
                    person.fax && 'Fax ' + person.fax,
                  ]
                    .filter(Boolean)
                    .join(' · '),
                  value: contactText(person),
                }))
              : matchingAddress(profile, key === 'bill_to' ? 'billing' : 'shipping', term).map(
                  (a) => ({ title: a.label, description: a.address, value: a.address }),
                );
          return (
            <ChooseValue
              key={key}
              label={labels[key]}
              search={term}
              setSearch={(s) => setSearch({ ...search, [key]: s })}
              options={options}
              value={choice[key]}
              select={(value) => {
                review(false);
                setChoice({ ...choice, [key]: value });
              }}
            />
          );
        })}
      </div>
      {!partial && (
        <p>
          Payment terms · {profile.terms || 'Blank'} · Ship via · {profile.ship_via || 'Blank'}
        </p>
      )}
      {replacing.length > 0 && (
        <div className="customer-confirm">
          <p>These entries on the order will change. Check the customer PO before saving.</p>
          <dl>
            {replacing.map((k) => (
              <div key={k}>
                <dt>
                  {
                    {
                      account_number: 'Account',
                      customer: 'Customer',
                      terms: 'Terms',
                      ship_via: 'Ship via',
                      ...labels,
                    }[k]
                  }
                </dt>
                <dd>
                  {doc[k]} → {proposed[k] || 'Blank'}
                </dd>
              </div>
            ))}
          </dl>
          <label>
            <input type="checkbox" checked={checked} onChange={(e) => review(e.target.checked)} />
            Replace these entries on the order
          </label>
        </div>
      )}
      <div className="sales-actions customer-apply">
        <span>
          {partial
            ? 'Only ' + labels[partial] + ' will change.'
            : 'The order keeps a copy of these details.'}
        </span>
        <button
          className="workspace-primary"
          type="button"
          disabled={(!!replacing.length && !checked) || !!(partial && !choice[partial])}
          onClick={() => pick.apply(proposed)}
        >
          Use on order
        </button>
      </div>
    </>
  );
}
