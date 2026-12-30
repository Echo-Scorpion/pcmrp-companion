import { expect, it } from 'vitest';
import { CommandJournal } from '../lib/commandJournal';
import { MemoryStorage } from '../pilot/testFixtures';
import {
  businessDate,
  preparationJob,
  readReportJob,
  validReportIntent,
  validReportReference,
} from './reportProtocol';
import type { ReportIntent, ReportReference } from './reportProtocol';

import { context, tableIntent, tableJob } from './reportTestFixtures';

it('persists exact empty membership and separates service Report commands from pilot and policy storage', () => {
  const storage = new MemoryStorage();
  const journal = new CommandJournal(
    context.instance_id,
    storage,
    'service-report',
    validReportIntent,
  );
  const preparation: ReportIntent = {
    ...tableIntent,
    kind: 'prepare',
    table_id: 'b'.repeat(64),
    visible_parts: [],
    filter_needs_only: true,
    filter_types: [],
  };
  const retained = journal.retain(preparation);
  const raw = [...storage.values.entries()][0];
  expect(raw[0]).toBe(`pcmrp-service:v1:${context.instance_id}:report-command:${retained.id}`);
  expect(JSON.parse(raw[1]).body.visible_parts).toEqual([]);
  expect(
    new CommandJournal(context.instance_id, storage, 'service-report', validReportIntent).load(),
  ).toEqual([retained]);
  expect(
    new CommandJournal(context.instance_id, storage, 'service-policy', validReportIntent).load(),
  ).toEqual([]);
  expect(
    new CommandJournal(context.instance_id, storage, 'report-command', validReportIntent).load(),
  ).toEqual([]);
});

it.each([
  { ...tableIntent, quantity: 3 },
  { ...tableIntent, output_path: 'private' },
  { ...tableIntent, aerials: null },
  { ...tableIntent, unit_types: null },
  { ...tableIntent, sales_order: [] },
  { ...tableIntent, business_date: '2026-02-30' },
  { ...tableIntent, policy_revision: '01' },
  { ...tableIntent, kind: 'prepare', table_id: 'b'.repeat(64), visible_parts: null },
  {
    kind: 'generate',
    expected_context: context,
    preparation_id: '1'.repeat(32),
    accepted_warning_ids: null,
  },
  {
    kind: 'generate',
    expected_context: context,
    preparation_id: '1'.repeat(32),
    generation_id: 'a'.repeat(64),
  },
])('rejects unsafe or ambiguous retained intent %#', (value) =>
  expect(validReportIntent(value)).toBe(false),
);

it.each(['2026-11-04', '2028-02-29'])(
  'validates an actual backend date without replacing it: %s',
  (value) => expect(businessDate(value)).toBe(true),
);
it.each(['0000-01-01', '2026-02-29', '11/04/2026'])(
  'rejects a noncanonical backend date: %s',
  (value) => expect(businessDate(value)).toBe(false),
);

it('accepts the complete canonical table and rejects identity/row/basis substitutions', () => {
  expect(readReportJob(tableJob(), context)).toEqual(tableJob());
  const variants = [
    { ...tableJob(), context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } },
    { ...tableJob(), business_date: '2026-11-05' },
    {
      ...tableJob(),
      table: {
        ...tableJob().table,
        items: [tableJob().table!.items[0], tableJob().table!.items[0]],
      },
    },
    { ...tableJob(), server_path: 'private' },
  ];
  for (const value of variants) expect(() => readReportJob(value, context)).toThrow();
  expect(
    readReportJob({ ...tableJob(), table: null, state: 'failed', error: 'no_units' }, context)
      .error,
  ).toBe('no_units');
});

it('projects the existing preparation response without adopting another operation', () => {
  const { job_id, operation: _operation, table: _table, pdf: _pdf, ...base } = tableJob();
  const value = {
    ...base,
    preparation_id: job_id,
    reviewed: {
      preparation_id: job_id,
      source: { last_load: null, is_stale: true, offline: false },
      warning_ids: [`${job_id}:source`],
      missing_drawings: [],
      drawing_problems: [],
    },
  };
  expect(preparationJob(value, context).operation).toBe('prepare');
  expect(() =>
    preparationJob({ ...value, reviewed: { ...value.reviewed, warning_ids: [] } }, context),
  ).toThrow();
});

it('retains a table scope and basis for restart while rejecting another person or operation', () => {
  const { kind: _kind, ...request } = tableIntent;
  const job = tableJob();
  const reference: ReportReference = {
    version: 1,
    context,
    job_id: job.job_id,
    operation: 'table',
    generation_id: job.generation_id,
    policy_revision: job.policy_revision,
    business_date: job.business_date,
    state: job.state,
    state_revision: job.state_revision,
    error: null,
    at: '2026-11-04T12:00:00Z',
    table_request: request,
    preparation_id: null,
    scope_label: 'Sales Orders: SO1',
    visible_count: null,
  };
  expect(validReportReference(reference)).toBe(true);
  expect(
    validReportReference({
      ...reference,
      context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' },
    }),
  ).toBe(false);
  expect(validReportReference({ ...reference, operation: 'generate' })).toBe(false);
  expect(validReportReference({ ...reference, generation_id: 'f'.repeat(64) })).toBe(false);
});
