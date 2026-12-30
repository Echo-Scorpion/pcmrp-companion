import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { planningScenario as example } from '../../tests/fixtures/planningScenario';
import { PlanningMaterials, PlanComparison } from './PlanningMaterials';
import { PlanningCenters } from './PlanningCenters';
import { PlanningReview } from './PlanningReview';
import { PlanningSaved, PlanningSources } from './PlanningSources';
import ProductionPlanning from './ProductionPlanning';
import { PlanningReleases } from './PlanningReleases';
import { InventorySession } from './inventorySession';
import { UserAccessContext } from './userAccess';
import {
  canPlan,
  calendarDraft,
  choiceDraft,
  nextDecision,
  updateRule,
  verified,
} from './planningDraft';
import type { ScheduleRecord, UserAccessResponse, WorkCalendar } from './generated/types.gen';

const access: UserAccessResponse = {
  context: {
    instance_id: '22222222-2222-4222-8222-222222222222',
    actor_sid: 'S-1-5-21-2-3-4-1001',
  },
  contract: 'companion-v1',
  role: 'Operator',
  systems: { enabled: ['planning', 'sales'], supervised: ['planning', 'sales'], revision: '3' },
  permissions: {
    manage_users: false,
    submit_suggestions: false,
    manage_part_types: false,
    assign_part_types: false,
  },
};
const lines = example.projection.lines!;
const [frame, seal] = lines;
const source = example.projection.sources[0];
const bench: WorkCalendar = {
  name: 'Bench A',
  owner: 'Fabrication',
  capacity: 1,
  closed: ['2027-01-05'],
};
const entry = {
  scenario_id: '11111111-1111-4111-8111-111111111111',
  revision: '1',
  name: 'Frame week',
  action: 'save' as const,
  reason: 'Check supplier arrival',
  actor_sid: access.context.actor_sid,
  recorded_at: '2027-01-04T14:35:00Z',
  source_check: example.check,
};
const saved: ScheduleRecord = {
  entry,
  history: [entry],
  run: example,
  stale: false,
  latest_revision: '1',
  current_check: example.check,
  more: false,
  contract: access.contract,
  context: access.context,
};
const noop = () => {};
const edit = { run: example, draft: example.draft, update: noop, inspect: noop };
describe('Planning workspace', () => {
  it('renders the active page only for an enrolled employee with Planning enabled', () => {
    const session = new InventorySession(access.context.instance_id);
    function render(employee: UserAccessResponse | null) {
      return renderToStaticMarkup(
        createElement(
          UserAccessContext.Provider,
          { value: employee },
          createElement(ProductionPlanning, { session, active: true, onHelp: noop }),
        ),
      );
    }
    expect(render(access)).not.toContain('New scenario');
    session.getSource = () => ({
      ...access,
      generation_id: example.generation_id,
      policy_revision: '1',
      freshness: { offline: false, is_stale: false, last_load: null },
    });
    expect(render(access)).toContain('Planning help');
    expect(render(access)).toContain('New scenario');
    expect(render(null)).not.toContain('Saved scenarios');
    expect(render({ ...access, systems: null })).not.toContain('New scenario');
  });
  it('shows selected and previously firm capacity alongside unused days and closures', () => {
    const draft = calendarDraft(example.draft, bench, lines);
    const run = {
      ...example,
      draft,
      projection: {
        ...example.projection,
        reserved: { [bench.name]: ['2027-01-04'] },
        lines: [
          { ...frame, center: bench.name, timing: { ...frame.timing, booked: ['2027-01-08'] } },
        ],
      },
    };
    const content = renderToStaticMarkup(createElement(PlanningCenters, { ...edit, draft, run }));
    expect(content).toContain('2027-01-04 · Bench A · 1 firm, 0 selected');
    expect(content).toContain('2027-01-08 · Bench A · 0 firm, 1 selected');
    expect(content).toContain('Closed');
  });
  it('shows one supplier quantity per part while retaining both requirement dates and job links', () => {
    const buy = {
      ...seal,
      action: 'buy' as const,
      shortage: '3',
      purchase_quantity: '42',
      purchase_unit: 'BX',
    };
    const run = {
      ...example,
      projection: {
        ...example.projection,
        lines: [
          frame,
          buy,
          { ...buy, line_id: 'other', timing: { ...buy.timing, latest_start: '2027-01-03' } },
        ],
      },
    };
    const markup = renderToStaticMarkup(createElement(PlanningReleases, { run, inspect: noop }));
    expect(markup.match(/42 BX/g)).toHaveLength(1);
    expect(markup).toContain('2027-01-03');
    expect(markup).toContain('2027-01-05');
    expect(markup).toContain('FRAME');
  });
  it('keeps an authenticated employee, role and system together even if an administrator loses Planning', () => {
    expect(canPlan(access, access)).toBe(true);
    expect(canPlan(access, null)).toBe(false);
    expect(canPlan(access, { ...access, context: { ...access.context, actor_sid: 'other' } })).toBe(
      false,
    );
    expect(canPlan(access, { ...access, role: 'Administrator' })).toBe(false);
    const disabled = { ...access, role: 'Administrator' as const, systems: null };
    expect(canPlan(disabled, disabled)).toBe(false);
  });
  it('keeps a manual zero and a safety target when assigning, editing or removing a calendar', () => {
    const draft = updateRule(example.draft, { part_number: 'FRAME', days: 0, minimum: '0.50' });
    const assigned = calendarDraft(draft, bench, lines);
    expect(assigned.rules).toEqual([
      { part_number: 'FRAME', days: 0, minimum: '0.50', center: bench.name },
    ]);
    expect(calendarDraft(assigned, { ...bench, capacity: 2 }, []).calendars).toHaveLength(1);
    expect(calendarDraft(assigned, null, [], bench.name).rules).toEqual([
      { part_number: 'FRAME', days: 0, minimum: '0.50' },
    ]);
    expect(example.draft.rules).toBeUndefined();
    expect(updateRule(assigned, { part_number: 'FRAME' }).rules).toEqual([]);
  });
  it('does not silently transfer a test date or obsolete links to a different order', () => {
    const other = { ...source, demand_id: 'sales:2', kind: 'sales' as const };
    const draft = {
      ...example.draft,
      required_on: '2027-01-09',
      dependencies: [{ before: seal.line_id, after: frame.line_id }],
    };
    const withTwo = choiceDraft(draft, other, lines);
    expect(withTwo.demand_ids).toEqual([source.demand_id, other.demand_id]);
    const withoutFirst = choiceDraft(withTwo, source, lines);
    expect(withoutFirst.required_on).toBeFalsy();
    expect(withoutFirst.dependencies).toEqual([]);
  });
  it('guards decisions against stale versions, edits and unavailable permissions, while allowing a withdrawal', () => {
    const review = { ...example, projection: { ...example.projection, blockers: [] } };
    const decision = (record: ScheduleRecord, employee = access) => nextDecision(record, employee);
    const ready = { ...saved, run: review };
    expect(decision(ready)).toBe('review');
    expect(decision(ready, { ...access, systems: null })).toBeUndefined();
    expect(decision(saved)).toBeUndefined();
    expect(decision({ ...ready, latest_revision: '2' })).toBeUndefined();
    expect(decision({ ...ready, stale: true })).toBeUndefined();
    const stale = { ...example.check, overdue: true };
    expect(verified(stale)).toBe(false);
    expect(decision({ ...ready, current_check: stale })).toBeUndefined();
    const authorized = { ...ready, entry: { ...entry, action: 'review' as const } };
    expect(decision(authorized)).toBeUndefined();
    const linked = {
      ...authorized,
      run: {
        ...review,
        firm_restrictions: [],
        projection: { ...review.projection, sources: [{ ...source, kind: 'sales' as const }] },
      },
    };
    expect(decision(linked)).toBe('firm');
    expect(
      decision(linked, { ...access, systems: { ...access.systems!, supervised: ['planning'] } }),
    ).toBeUndefined();
    expect(
      decision({
        ...linked,
        run: {
          ...linked.run,
          projection: { ...linked.run.projection, lines: [{ ...seal, action: 'buy' }] },
        },
      }),
    ).toBeUndefined();
    expect(decision({ ...ready, entry: { ...entry, action: 'firm' }, stale: true })).toBe(
      'withdraw',
    );
  });
  it('shows the dated comparison and the exact shelf, purchase and parent evidence on the occurrence', () => {
    const summary = renderToStaticMarkup(
      createElement(PlanComparison, { run: example, inspect: noop }),
    );
    expect(summary).toContain('2027-01-05');
    expect(summary).toContain('2027-01-11');
    expect(summary).toContain('Unknown');
    const evidence = renderToStaticMarkup(
      createElement(PlanningMaterials, { ...edit, focusId: seal.line_id }),
    );
    for (const value of [
      'PO 812 / 1',
      '2027-01-08',
      '3 days late',
      'FRAME',
      '6 EA',
      'Test receipt',
      'Safety stock',
    ]) {
      expect(evidence).toContain(value);
    }
    const denied = { ...example, inputs: { ...example.inputs, purchasing: false } };
    expect(
      renderToStaticMarkup(
        createElement(PlanningMaterials, { ...edit, run: denied, focusId: seal.line_id }),
      ),
    ).not.toContain('Test receipt');
  });
  it('shows the order and receipt at a glance and keeps exact source keys under details', () => {
    for (const [kind, reference, expected] of [
      ['order', '007', 'Order 007'],
      ['job', 'WO-17', 'Released job WO-17'],
      ['sales', 'CS-000015', 'Pilot sales CS-000015'],
      ['target', 'Safety stock', 'Safety stock'],
      ['deficit', 'Negative stock', 'Negative stock'],
    ] as const) {
      const demand = { ...source, kind, reference };
      const receipt = { ...seal.receipts[0], supply_id: 'pcmrp-po-line:000812:001' };
      const run = {
        ...example,
        projection: {
          ...example.projection,
          sources: [demand],
          lines: [frame, { ...seal, receipts: [receipt] }],
        },
      };
      const html = renderToStaticMarkup(
        createElement(PlanningMaterials, { ...edit, run, focusId: seal.line_id }),
      );
      const visible = html.replace(/<details class="pp-source-ids">[\s\S]*?<\/details>/g, '');
      expect(visible).toContain(expected);
      expect(visible).not.toContain('Safety stock Safety stock');
      expect(visible).not.toContain('Negative stock Negative stock');
      expect(visible).toContain('PO 000812 · Line 001');
      expect(visible).toContain('Used by #1 FRAME');
      expect(visible).not.toContain(frame.demand_id);
      expect(visible).not.toContain(receipt.supply_id);
      expect(html).toContain(seal.line_id);
      expect(html).toContain(receipt.supply_id);
    }
  });

  it('keeps split and dated receipts distinct and preserves unrecognized references', () => {
    for (const [id, expected] of [
      ['pcmrp-po-line:00%2F5:00%3A02', 'PO 00/5 · Line 00:02'],
      ['pcmrp-po-line:0008:01:arrival:2027-01-02', 'PO 0008 · Line 01 · Arrival 2027-01-02'],
      ['proposal:pcmrp-po-line:0008:01', 'Proposed PO 0008 · Line 01'],
      ['pcmrp-po-line:%ZZ:3', 'pcmrp-po-line:%ZZ:3'],
      ['pcmrp-po-line::2', 'pcmrp-po-line::2'],
      ['pcmrp-po-line:Q1:02:other', 'pcmrp-po-line:Q1:02:other'],
      ['PO 812 / 1', 'PO 812 / 1'],
    ]) {
      const row = { ...seal.receipts[0], supply_id: id };
      const run = {
        ...example,
        projection: {
          ...example.projection,
          sources: [],
          lines: [frame, { ...seal, receipts: [row] }],
        },
      };
      const html = renderToStaticMarkup(
        createElement(PlanningMaterials, { ...edit, run, focusId: seal.line_id }),
      );
      expect(html).toContain(expected);
      expect(html).toContain('Source unavailable');
      expect(html).not.toContain('Demand  ·');
    }
  });

  it('distinguishes the manufacturing deadline from balance receipt availability', () => {
    const mixed = {
      ...seal,
      action: 'make' as const,
      shortage: '1',
      timing: {
        ...seal.timing,
        need_by: '2027-01-07',
        build_by: '2027-01-06',
        latest_start: '2027-01-06',
        booked: ['2027-01-04'],
      },
    };
    const run = { ...example, projection: { ...example.projection, lines: [frame, mixed] } };
    const evidence = renderToStaticMarkup(
      createElement(PlanningMaterials, { ...edit, run, focusId: seal.line_id }),
    );
    expect(evidence).toContain('Need by 2027-01-07 · Build by 2027-01-06');
  });
  it('distinguishes optional access limits and keeps a released job separate', () => {
    const page = {
      ...example,
      contract: access.contract,
      context: access.context,
      inputs: {
        ...example.inputs,
        jobs_state: 'not_installed' as const,
        leads_state: 'buy_only' as const,
      },
      projection: {
        ...example.projection,
        sources: [
          source,
          { ...source, kind: 'job' as const, demand_id: 'job:7', reference: 'WO-7' },
        ],
      },
    };
    const content = renderToStaticMarkup(
      createElement(PlanningSources, {
        page,
        find: {},
        search: noop,
        choose: noop,
        selected: [source],
      }),
    );
    expect(content).toMatch(/not installed/i);
    expect(content).toContain('Make leads require Dispatch supervision');
    expect(content).toContain('WO-7');
    expect(content).toContain('disabled');
  });
  it('exposes booking details and audit history while a changed comparison cannot be saved', () => {
    const draft = calendarDraft(example.draft, bench, lines);
    const view = renderToStaticMarkup(createElement(PlanningCenters, { ...edit, draft }));
    expect(view).toContain('Bench A');
    expect(view).toContain('Fabrication');
    expect(view).toContain('2027-01-05');
    const review = renderToStaticMarkup(
      createElement(PlanningReview, {
        run: example,
        access,
        record: saved,
        canSave: false,
        canDecide: false,
        open: noop,
        submit: noop,
        historyOffset: 0,
        name: 'Frame week',
        reason: 'Checked',
        rename: noop,
        explain: noop,
      }),
    );
    expect(review).toContain('Check supplier arrival');
    expect(review).toContain(entry.actor_sid);
    expect(review).toContain('disabled');
    expect(review).not.toContain('Mark reviewed');
  });
  it('allows supervisors to release a restricted reference without displaying or opening a linked scenario', () => {
    const props = {
      page: {
        contract: access.contract,
        context: access.context,
        entries: [],
        restricted: [{ scenario_id: entry.scenario_id, revision: '3' }],
        more: false,
      },
      offset: 0,
      go: noop,
      open: noop,
    };
    const worker = renderToStaticMarkup(createElement(PlanningSaved, props));
    expect(worker).not.toContain('Withdraw booking');
    expect(worker).not.toContain(entry.scenario_id);
    const supervisor = renderToStaticMarkup(
      createElement(PlanningSaved, { ...props, withdrawRestricted: noop }),
    );
    expect(supervisor).toContain('Planning reference ' + entry.scenario_id + ' · Revision 3');
    expect(supervisor).toContain('Withdrawal reason');
    expect(supervisor).toContain('I verified this booking reference');
    expect(supervisor).toMatch(/<button[^>]*disabled[^>]*>Withdraw booking/);
    expect(supervisor).not.toContain('No saved scenarios');
    expect(supervisor).not.toContain(entry.name);
    expect(supervisor).not.toContain(entry.actor_sid);
    expect(supervisor).not.toContain('pp-source');
  });
});
