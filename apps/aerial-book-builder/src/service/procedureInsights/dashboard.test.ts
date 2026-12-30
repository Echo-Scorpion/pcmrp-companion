import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { LeanCommands } from '../leanCommands';
import type { LeanOwner } from '../leanClient';
import type { UserAccessResponse } from '../generated/types.gen';
import type { InventorySession } from '../inventorySession';
import Procedures from '../Procedures';
import { UserAccessContext } from '../userAccess';
import ProcedureInsights from './index';
import { ReportResults } from './ReportResults';
import { record, snapshot, task } from './testData';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const owner: LeanOwner = {
  context: snapshot().context,
  commands: new LeanCommands(),
  valid: () => true,
  lost: vi.fn(),
  supervise: true,
  procedures: true,
  purchasing: false,
};
const routes = { back: vi.fn(), open: vi.fn() };

it('offers the team dashboard only to an active supervisor outside a job or revision', () => {
  function catalog(
    supervise: boolean,
    extra: { active?: boolean; job?: string; revision?: string } = {},
  ) {
    const access: UserAccessResponse = {
      context: owner.context,
      contract: 'companion-v1',
      role: 'Operator',
      permissions: {
        assign_part_types: false,
        manage_part_types: false,
        manage_users: false,
        submit_suggestions: false,
      },
      systems: {
        enabled: ['procedures'],
        supervised: supervise ? ['procedures'] : [],
        revision: '4',
      },
    };
    const session = {
      getSource: () => access,
      getSnapshot: () => ({ access }),
      subscribe: () => () => {},
    } as unknown as InventorySession;
    return renderToStaticMarkup(
      createElement(
        UserAccessContext.Provider,
        { value: access },
        createElement(Procedures, { active: true, session, ...extra }),
      ),
    );
  }
  expect(catalog(true)).toContain('Activity dashboard');
  expect(catalog(false)).not.toContain('Activity dashboard');
  expect(catalog(true, { active: false })).toBe('');
  expect(catalog(true, { job: 'J-52' })).not.toContain('Activity dashboard');
  expect(catalog(true, { revision: '1' })).not.toContain('Activity dashboard');
});

it('never mounts a report after losing supervision, the account or Procedures', () => {
  for (const change of [{ supervise: false }, { procedures: false }, { valid: () => false }]) {
    const html = renderToStaticMarkup(
      createElement(ProcedureInsights, { ...routes, owner: { ...owner, ...change } }),
    );
    expect(html).not.toMatch(/Station|First day|Export Excel/);
    expect(html).toContain('supervisor');
  }
  const html = renderToStaticMarkup(createElement(ProcedureInsights, { ...routes, owner }));
  expect(html).toContain('Activity dashboard');
  expect(html).toContain('Last 30 days');
});

it('provides named drilldowns, distinct run and schedule totals and a path back to the summary', () => {
  const data = snapshot({ records: [record({ failed: [2], critical_failed: [2] })] });
  const view = { sid: '', search: '', by: 'station' as const };
  const props = { data, owner, scope: {}, view, change: vi.fn(), inspect: vi.fn() };
  const summary = renderToStaticMarkup(createElement(ReportResults, props));
  expect(summary).toContain('Bay 4');
  expect(summary).toContain('Open holds');
  expect(summary).toContain('Critical failures');
  expect(summary).toContain('Still overdue');
  expect(summary).toContain('Export Excel');
  const drill = renderToStaticMarkup(
    createElement(ReportResults, {
      ...props,
      view: { ...view, selected: { metric: 'unstarted' } },
    }),
  );
  expect(drill).toContain('Back to summary');
  expect(drill).toContain('Open check');
  expect(drill).toContain(task().task_id);
  expect(drill).not.toContain('Open record');
});
