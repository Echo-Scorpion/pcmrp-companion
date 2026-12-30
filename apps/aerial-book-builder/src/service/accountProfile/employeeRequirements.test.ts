import { expect, it } from 'vitest';
import { employeeRequirements } from './employeeRequirements';

it('lists every missing step without echoing the inputs and matches the service character count', () => {
  const input = { name: '   ', username: 'invalid user', temporaryLength: 14, validLimit: false };
  const missing = employeeRequirements(input);
  expect(missing).toHaveLength(4);
  expect(missing.join(' ')).not.toContain(input.username);
  expect(
    employeeRequirements({ name: 'Avery', username: 'avery.test-2', temporaryLength: 15 }),
  ).toEqual([]);
  expect(employeeRequirements({ temporaryLength: Array.from('😀'.repeat(8)).length })).toHaveLength(
    1,
  );
  expect(employeeRequirements({ username: 'Kelvin' })).toHaveLength(1);
});

it('distinguishes incomplete Windows and invitation details and supports a basic invitation', () => {
  expect(employeeRequirements({ windows: false })).toHaveLength(1);
  expect(employeeRequirements({ email: 'invalid', selection: false }).join(' ')).toMatch(
    /work email.*procedure tag/,
  );
  expect(employeeRequirements({ email: 'domain', selection: true })).toHaveLength(1);
  expect(
    employeeRequirements({ name: 'Casey', username: 'casey', email: 'allowed', selection: true }),
  ).toEqual([]);
});
