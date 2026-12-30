import { expect, it } from 'vitest';
import { peopleHeader } from '../skillsTools';
import { planPeople, removePerson, singlePerson } from './teamImport';
const member = { employee_id: 'E1', employee: 'Casey Lee', station: 'Assembly', shift: 'Day' };
const fields = { employee_id: 'E2', employee: 'River May', station: 'Bench', shift: 'Night' };
const current = { employees: ['E1'] };

it('matches an existing ID, previews a mixed team, and stages only closed, record-only additions', () => {
  const mixed = planPeople(
    'Employee ID,Name,Station,Shift\nE1,Casey Lee,Assembly,Day\nE2,River May,Bench,Night',
    current,
    [member],
  );
  expect(mixed.entries).toHaveLength(2);
  expect(mixed.change).toEqual({ employees: ['E1', 'E2'], new_people: [fields] });
  expect(JSON.stringify(mixed.change)).not.toMatch(/account_sid|sign|archived|level|target/);
  expect(removePerson(mixed.change, 'E2')).toEqual({ employees: ['E1'] });
  expect(
    planPeople(singlePerson({ ...fields, employee: 'May, River' }), current, [member]).change
      .new_people?.[0].employee,
  ).toBe('May, River');
});

it('preserves leading zeros, trims tags, and refuses duplicate or changed identities', () => {
  const data = peopleHeader + '\nE2,River May,Bench,Night,0012,Shipping,Lead|Lift';
  const plan = planPeople(data, current, [member]);
  expect(plan.change.new_people?.[0].details).toEqual({
    clock_number: '0012',
    department: 'Shipping',
    tags: ['Lead', 'Lift'],
  });
  expect(() => planPeople(data, plan.change, [member])).toThrow(/already|selected/);
  expect(() => planPeople(data, current, [{ ...fields, shift: 'Day' }])).toThrow(/E2/);
  expect(() =>
    planPeople(data, current, [{ ...fields, details: { clock_number: '998' } }]),
  ).toThrow(/E2/);
  expect(() => planPeople(data, current, [], new Set(['E2']))).toThrow(/E2/);
  expect(() => planPeople('E1,Casey,Here,Day\nE1,Casey,Here,Day', current, [member])).toThrow(/E1/);
  expect(() =>
    planPeople(
      'E2,River,Here,Day',
      { employees: Array.from({ length: 100 }, (_, i) => 'A' + i) },
      [],
    ),
  ).toThrow(/100/);
});
