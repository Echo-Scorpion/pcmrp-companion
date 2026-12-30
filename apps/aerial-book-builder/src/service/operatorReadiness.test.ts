import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ReadinessFacts } from './OperatorReadinessView';
import type { OperatorReadinessResponse } from './generated/types.gen';
import { readiness } from './operatorReadiness';
import { context } from './reportTestFixtures';

const evidence: OperatorReadinessResponse = {
  context,
  contract: 'companion-v1',
  recorded_at: '2026-12-24T09:30:00Z',
  backup: {
    kind: 'base',
    captured_at: '2026-12-24T08:00:00Z',
    uploaded_at: '2026-12-24T08:02:00Z',
  },
  restore: {
    completed_at: '2026-12-07T09:00:00Z',
    scope: 'isolated',
    coverage: ['database', 'documents'],
  },
  source_backup_at: null,
  source_restore: null,
};
const html = (result: OperatorReadinessResponse) =>
  renderToStaticMarkup(createElement(ReadinessFacts, { result: readiness(result, context) }));
it('distinguishes verified package, earlier restore and unknown source without any actions', () => {
  const body = html(evidence);
  for (const term of [
    '2026-12-24 08:02',
    '2026-12-07 09:00',
    'Isolated exercise',
    'Retained documents',
    'Independent source',
    'Unknown',
  ])
    expect(body).toContain(term);
  expect(body).not.toContain(context.actor_sid);
  expect(body).not.toMatch(/<button|<form|href=/);
});
it('can show a source restore and a log upload with no established service restore', () => {
  const body = html({
    ...evidence,
    backup: { ...evidence.backup!, kind: 'wal' },
    restore: null,
    source_restore: {
      scope: 'operational',
      coverage: ['independent_source'],
      completed_at: '2026-12-06T20:05:30Z',
    },
  });
  expect(body).toContain('Transaction log');
  expect(body).toContain('Operational recovery');
  expect(body).not.toContain('Retained documents');
});
it('shows no positive results when there is no reviewed index', () => {
  const output = html({ ...evidence, recorded_at: null, backup: null, restore: null });
  expect(output.match(/Unknown/g)).toHaveLength(4);
  expect(output).toContain('No reviewed evidence');
});
it.each([
  { context: { ...context, instance_id: crypto.randomUUID() } },
  { recorded_at: null },
  { recorded_at: '2026-02-31T10:00:00Z' },
  { backup: { ...evidence.backup, kind: 'package' } },
  { backup: { ...evidence.backup, uploaded_at: '2026-12-24T07:55:00Z' } },
  { source_backup_at: '2026-12-24T10:55:00Z' },
  { restore: { ...evidence.restore, scope: 'release' } },
  { restore: { ...evidence.restore, coverage: ['inventory', 'inventory'] } },
  { restore: { ...evidence.restore, coverage: ['independent_source'] } },
  { source_restore: evidence.restore },
  { restore: { ...evidence.restore, path: 'other' } },
  { host: 'internal' },
])('hides changed, out-of-order or malformed evidence %#', (extra) => {
  expect(() => readiness({ ...evidence, ...extra }, context)).toThrow();
});
