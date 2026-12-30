import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { accountProblem, inventoryProblem } from './startupSupport';
import { LaunchSupport } from './LaunchSupport';

it('keeps startup advice specific to the selected profile without offering automatic repair', () => {
  const show = (cause: 'mode' | 'launch' | 'setup' | 'practice') =>
    renderToStaticMarkup(createElement(LaunchSupport, { cause }));
  expect(show('mode')).toContain('OP-MODE');
  expect(show('launch')).toContain('OP-LAUNCH');
  expect(show('setup')).toContain('approved Companion installer');
  expect(show('practice')).toContain('practice profile');
  expect(show('practice')).not.toContain('installer');
  expect(show('setup')).not.toMatch(/button|href=/);
});

it('gives the same safe guidance for both exact sign-in rejections', () => {
  const short = 'Check your username and password.';
  const guidance = `${short} An expired temporary password can be reset in Settings.`;
  expect(accountProblem(new Error(short))).toBe(guidance);
  expect(accountProblem(guidance)).toBe(guidance);
  for (const message of [`${short} Unknown employee: secret`, `${guidance} secret`]) {
    const advice = accountProblem(new Error(message));
    expect(advice).toContain('OP-UNKNOWN');
    expect(advice).not.toContain('secret');
  }
});

it('identifies only verified account errors and never echoes unknown text', () => {
  expect(
    accountProblem(
      'This account does not currently have access. Ask your Companion administrator to check it in Settings.',
    ),
  ).toContain('OP-ACCESS');
  expect(accountProblem('Too many attempts. Wait five minutes and try again.')).toContain(
    'five minutes',
  );
  expect(
    accountProblem(new Error('Companion is still busy signing people in. Please try again.')),
  ).toContain('busy');
  expect(
    accountProblem(
      'Could not reach the Companion service. Check your office connection and try again.',
    ),
  ).toContain('OP-CONNECT');
  for (const value of ['secret', new Error('secret'), { message: 'secret' }]) {
    const advice = accountProblem(value);
    expect(advice).toContain('OP-UNKNOWN');
    expect(advice).not.toContain('secret');
  }
});

it('distinguishes a denied request from a busy read and from unknown failures', () => {
  expect(inventoryProblem(503, { error: 'capacity' })).toContain('OP-BUSY');
  expect(inventoryProblem(503, { error: 'capacity', extra: 'secret' })).toContain('OP-SERVICE');
  expect(inventoryProblem(403, { error: 'capacity' })).toContain('OP-ACCESS');
  expect(inventoryProblem(500, { error: 'forbidden' })).toContain('OP-UNKNOWN');
});
