import type {
  SalesCustomerAddress,
  SalesCustomerProfile,
  SalesCustomerContact,
  SalesDocument,
} from '../generated/types.gen';

export type CustomerFields = Pick<
  SalesDocument,
  'account_number' | 'customer' | 'terms' | 'ship_via' | 'contact' | 'bill_to' | 'ship_to'
>;
export type Choice = Pick<CustomerFields, 'contact' | 'bill_to' | 'ship_to'>;
export type Purpose = 'billing' | 'shipping';
const sameKey = (text: string) => text.trim().replace(/\s+/g, ' ').toUpperCase();
const matches = (term: string, values: string[]) =>
  values.some((v) => sameKey(v).includes(sameKey(term)));
export function matchingContacts(profile: SalesCustomerProfile, search: string) {
  const people = profile.primary_contact
    ? [profile.primary_contact, ...profile.contacts]
    : profile.contacts;
  return people.filter((c) => matches(search, Object.values(c)));
}
export function matchingAddress(profile: SalesCustomerProfile, purpose: Purpose, search: string) {
  const selections: SalesCustomerAddress[] = profile.main_address
    ? [{ label: 'Main address', purpose: 'main', address: profile.main_address }]
    : [];
  return [...selections, ...profile.addresses].filter(
    (a) =>
      (a.purpose === purpose || a.purpose === 'both' || a.purpose === 'main') &&
      matches(search, [a.label, a.address]),
  );
}
export function contactText(c: SalesCustomerContact) {
  const line = [c.name, c.email, c.phone].filter(Boolean).join(' · ');
  return line.length <= 256 ? line : c.name;
}
function defaultAddress(profile: SalesCustomerProfile, purpose: Purpose) {
  const available = matchingAddress(profile, purpose, '');
  const specific = available.filter((a) => a.purpose === purpose || a.purpose === 'both');
  const matches = specific.length ? specific : available;
  return matches.length === 1 ? matches[0].address : '';
}
export function initialChoice(profile: SalesCustomerProfile): Choice {
  const person =
    profile.primary_contact ?? (profile.contacts.length === 1 ? profile.contacts[0] : null);
  return {
    bill_to: defaultAddress(profile, 'billing'),
    ship_to: defaultAddress(profile, 'shipping'),
    contact: person ? contactText(person) : '',
  };
}
export function customerFields(profile: SalesCustomerProfile, choice: Choice): CustomerFields {
  const { customer, account_number, terms, ship_via } = profile;
  return { customer, account_number, terms, ship_via, ...choice };
}
export function applyChoice(
  order: SalesDocument,
  profile: SalesCustomerProfile,
  choice: Choice,
  delivered: boolean,
) {
  if (
    profile.warning ||
    !profile.account_number.trim() ||
    !profile.customer.trim() ||
    (delivered && order.account_number !== profile.account_number)
  )
    return;
  return { ...order, ...customerFields(profile, choice) };
}
