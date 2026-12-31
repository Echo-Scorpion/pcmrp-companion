import { expect, it } from 'vitest';
import { emptyOrder } from '../salesState';
import type { SalesCustomerProfile } from '../generated/types.gen';
import { applyChoice, initialChoice, matchingAddress, matchingContacts } from './selection';

const profile: SalesCustomerProfile = {
  customer_id: 'd'.repeat(64),
  customer: 'Invented customer',
  account_number: 'C1',
  revision: '1',
  origin: 'imported',
  warning: '',
  contact_count: 2,
  address_count: 3,
  terms: 'Net 30',
  ship_via: 'Ground',
  main_address: 'Main street',
  primary_contact: { name: 'Taylor', role: 'Main', email: '', phone: '', fax: '' },
  contacts: [
    { name: 'Jess', role: 'Accounts', email: 'account@example.test', phone: '555-0142', fax: '' },
  ],
  addresses: [
    { purpose: 'billing', label: 'Office', address: 'Accounting 45' },
    { purpose: 'shipping', label: 'Shipping', address: 'Dock 3' },
  ],
  changed_by: null,
  changed_at: null,
};
it('prefers purpose-specific locations, searches a contact by phone and never offers a billing-only address for shipping', () => {
  expect(initialChoice(profile)).toMatchObject({
    bill_to: 'Accounting 45',
    ship_to: 'Dock 3',
    contact: 'Taylor',
  });
  expect(matchingContacts(profile, '0142').map((c) => c.name)).toEqual(['Jess']);
  expect(matchingAddress(profile, 'billing', 'Office').map((a) => a.address)).toEqual([
    'Accounting 45',
  ]);
  expect(matchingAddress(profile, 'shipping', 'Accounting')).toEqual([]);
  expect(
    initialChoice({
      ...profile,
      addresses: [
        ...profile.addresses,
        { purpose: 'shipping', label: 'Dock 2', address: 'Second' },
      ],
    }).ship_to,
  ).toBe('');
});
it('fills an explicit snapshot, keeps commercial lines and blocks account changes after fulfillment', () => {
  const order = { ...emptyOrder(), customer_po: 'KEEP', account_number: 'C2', ship_to: 'Old dock' };
  const chosen = initialChoice(profile);
  const updated = applyChoice(order, profile, chosen, false);
  expect(updated).toMatchObject({
    customer: 'Invented customer',
    account_number: 'C1',
    contact: 'Taylor',
    terms: 'Net 30',
    ship_to: 'Dock 3',
    customer_po: 'KEEP',
  });
  expect(updated?.lines).toBe(order.lines);
  expect(order.ship_to).toBe('Old dock');
  expect(applyChoice(order, profile, chosen, true)).toBeUndefined();
  expect(applyChoice(order, { ...profile, warning: 'Conflict' }, chosen, false)).toBeUndefined();
});
