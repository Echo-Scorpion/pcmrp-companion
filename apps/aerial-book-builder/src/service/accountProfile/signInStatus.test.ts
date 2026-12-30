import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { UiLanguageContext } from '../interfaceLanguage';
import { CompanyOptions } from '../CompanyOptions';
import type { AccountSignIn, ProfileStatus } from '../generated/types.gen';
import { checkedSignIn } from './signInStatus';
import { activationReady, checkedMfaResult } from './mfaActivation';
import { SignInSummary } from './SignInCheck';

const context = { instance_id: crypto.randomUUID(), actor_sid: 'S-1-5-21-1-2-3-1100' };
const base: ProfileStatus = {
  contract: 'companion-v1',
  context,
  revision: '2',
  account_kind: 'windows',
  contact: 'person@example.invalid',
  pending_contact: null,
  mail_ready: true,
  can_invite: false,
  can_remove: true,
  removal_reason: null,
};
const readiness = { enabled: 5, mapped: 3, unassigned: 2, mapped_administrators: 1, inactive: 1 };
const admin: AccountSignIn = { method: 'company', mode: 'required_mfa', mapped: true, readiness };

it('only presents a staged activation to a current administrator with coherent sign-in counts', () => {
  const counts = { enabled: 5, mapped: 5, unassigned: 0, mapped_administrators: 2, inactive: 0 };
  const activation = { revision: '12', tested: 5, fresh: true };
  const staged = { ...admin, mode: 'optional', readiness: counts, activation };
  const status = (overrides: Record<string, unknown> = {}) =>
    checkedSignIn({ ...base, sign_in: { ...staged, ...overrides } }, context, true);
  expect(status()).toEqual(staged);
  expect(activationReady(status())).toBe(true);
  expect(activationReady(admin)).toBe(false);
  expect(activationReady(status({ activation: { ...activation, tested: 4 } }))).toBe(false);
  expect(activationReady(status({ activation: { ...activation, fresh: false } }))).toBe(false);
  expect(activationReady(status({ readiness: { ...counts, inactive: 1 } }))).toBe(false);
  for (const override of [
    { mode: 'off' },
    { mode: 'required_mfa' },
    { method: 'windows' },
    { activation: null },
    { activation: undefined },
    ...[
      { revision: '0' },
      { revision: '1.0' },
      { tested: -1 },
      { tested: 1.5 },
      { tested: 6 },
      { fresh: 1 },
      { tested: 0 },
      { subject: 'another' },
    ].map((patch) => ({ activation: { ...activation, ...patch } })),
  ])
    expect(() => status(override)).toThrow();
  expect(() => checkedSignIn({ ...base, sign_in: staged }, context, false)).toThrow();
});

it('binds the MFA receipt to the same account, advancing policy and exact success code', () => {
  const receipt = { contract: 'companion-v1', context, revision: '14', status: 'required_mfa' };
  const check = (http: number, change: Record<string, unknown>) =>
    checkedMfaResult(http, { ...receipt, ...change }, context, '12');
  expect(check(200, {})).toBe('required_mfa');
  for (const status of ['check_sign_ins', 'sign_in_again', 'changed_policy', 'changed_command']) {
    expect(check(409, { status })).toBe(status);
    expect(() => check(200, { status })).toThrow();
  }
  for (const change of [
    { contract: 'future' },
    { revision: '12' },
    { revision: '11' },
    { revision: 13 },
    { context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1200' } },
    { mode: 'off' },
  ])
    expect(() => check(200, change)).toThrow();
  expect(() => check(409, {})).toThrow();
  expect(() => check(503, {})).toThrow();
});

it('accepts a personal linking status independently of how this session authenticated', () => {
  const sign_in = { method: 'windows', mode: 'optional', mapped: true };
  const result = checkedSignIn({ ...base, sign_in }, context, false);
  expect(result).toEqual(sign_in);
  const shown = renderToStaticMarkup(createElement(SignInSummary, { status: result }));
  expect(shown).toContain('Windows account');
  expect(shown).toContain('Linked to company sign-in');
  expect(shown).not.toMatch(
    /S-1-|example.invalid|https|Unassigned|Administrator check|<input|href=|<button/,
  );
  expect(
    checkedSignIn(
      { ...base, account_kind: 'managed', sign_in: { ...sign_in, method: 'employee' } },
      context,
      false,
    ),
  ).toMatchObject({ method: 'employee' });
});

it('rejects stale roles, wrong identity, unexpected fields and contradictory readiness counts', () => {
  expect(checkedSignIn({ ...base, sign_in: admin }, context, true)).toEqual(admin);
  expect(() => checkedSignIn({ ...base, sign_in: admin }, context, false)).toThrow();
  expect(() =>
    checkedSignIn(
      { ...base, sign_in: admin },
      { ...context, instance_id: crypto.randomUUID() },
      true,
    ),
  ).toThrow();
  expect(() => checkedSignIn(base, context, true)).toThrow();
  for (const change of [
    { mode: 'off' },
    { mode: 'unknown' },
    { method: 'windows' },
    { method: 'employee' },
    { mapped: false },
    { mapped: null },
    { readiness: undefined },
    { issuer: 'https://example.invalid' },
    { subject: context.actor_sid },
    { mfa: 'secret' },
    ...[
      { enabled: 0 },
      { unassigned: -1 },
      { mapped: 4 },
      { inactive: 0.5 },
      { mapped_administrators: 0 },
      { mapped_administrators: 4 },
      { bindings: [] },
    ].map((patch) => ({ readiness: { ...readiness, ...patch } })),
  ]) {
    expect(() =>
      checkedSignIn({ ...base, sign_in: { ...admin, ...change } }, context, true),
    ).toThrow();
  }
  expect(() =>
    checkedSignIn(
      { ...base, sign_in: { method: 'employee', mode: 'optional', mapped: false } },
      context,
      false,
    ),
  ).toThrow();
});

it('explains missing links and recovery without offering an enrollment action or a password fallback', () => {
  const summary = renderToStaticMarkup(createElement(SignInSummary, { status: admin }));
  expect(summary).toContain('Required with multifactor authentication (MFA)');
  expect(summary).toContain('Unassigned');
  expect(summary).toContain('2');
  expect(summary).toContain('service owner');
  expect(summary).not.toMatch(/S-1-|@|https|<a |<button|<input|password reset/i);
  const spanish = renderToStaticMarkup(
    createElement(
      UiLanguageContext.Provider,
      { value: 'es' },
      createElement(SignInSummary, { status: admin }),
    ),
  );
  expect(spanish).toContain('Sin asignar');
  expect(spanish).toContain('MFA');
  const off = renderToStaticMarkup(
    createElement(SignInSummary, { status: { method: 'employee', mode: 'off' } }),
  );
  expect(off).toContain('Companion password');
  expect(off).toContain('Company sign-in is off');
  expect(off).not.toContain('Unassigned');
  const personal = renderToStaticMarkup(
    createElement(SignInSummary, {
      status: { method: 'windows', mode: 'optional', mapped: false },
    }),
  );
  expect(personal).toContain('Not linked to company sign-in');
  expect(personal).toContain('service owner');
});

it('keeps the original company sign-in action and explains broken connections and second factor recovery', () => {
  const props = { busy: false, waiting: false, start: vi.fn(), check: vi.fn() };
  const required = renderToStaticMarkup(
    createElement(CompanyOptions, {
      ...props,
      policy: { mode: 'required_mfa', provider: 'Example workplace' },
    }),
  );
  expect(required).toContain('Sign in with Example workplace');
  expect(required).toContain('second verification');
  expect(required).toContain('sign-in support');
  expect(required).not.toMatch(/temporary password|input|mailto:|http/);
  const failed = renderToStaticMarkup(
    createElement(CompanyOptions, { ...props, policy: 'failed' }),
  );
  expect(failed).toContain('Check again');
  expect(failed).toContain('service owner');
  const disabled = renderToStaticMarkup(
    createElement(CompanyOptions, { ...props, policy: { mode: 'off', provider: null } }),
  );
  expect(disabled).toContain('Company sign-in is off');
  expect(disabled).not.toContain('<button');
  expect(props.start).not.toHaveBeenCalled();
});
