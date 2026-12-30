import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { planningScenario } from '../../tests/fixtures/planningScenario';
import { PlanningCenters } from './PlanningCenters';
import { PlanningReleases } from './PlanningReleases';
import {
  calendarLoad,
  capacityWindow,
  closedOn,
  dependencyProblem,
  plusDays,
} from './planningCapacity';
import { calendarDraft, choiceDraft } from './planningDraft';
import type { ScheduleDraft, ScheduleRun, WorkCalendar } from './generated/types.gen';

const center: WorkCalendar = { name: 'Press', owner: 'Team', capacity: 2 };
const [frame, seal] = planningScenario.projection.lines!;
const noop = () => {};

describe('Production scheduling properties', () => {
  it('places every known release date before undated work, including the last supported day', () => {
    for (const latest of ['2029-01-02', '9999-12-31']) {
      const lines = [null, latest, '2027-01-04'].map((latest_start, index) => ({
        ...frame,
        line_id: 'ORDER' + index,
        part_number: 'PART-' + index,
        action: 'make' as const,
        timing: { ...frame.timing, latest_start },
      }));
      for (const order of [lines, [...lines].reverse()]) {
        const run = {
          ...planningScenario,
          projection: { ...planningScenario.projection, lines: order },
        };
        const html = renderToStaticMarkup(createElement(PlanningReleases, { run, inspect: noop }));
        const positions = ['PART-2', 'PART-1', 'PART-0'].map((part) => html.indexOf(part));
        expect(positions.every((value) => value !== -1)).toBe(true);
        expect(positions).toEqual([...positions].sort((a, b) => a - b));
      }
    }
  });
  it('accepts an extra dependency exactly when a three-job ordering exists after current edits', () => {
    const [a, b, c] = ['frame', 'frame/10:A', 'frame/10:A/B'];
    const orders = [
      [a, b, c],
      [a, c, b],
      [b, a, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ];
    const ids = [a, b, c];
    const edges = ids.flatMap((before) =>
      ids.filter((after) => before !== after).map((after) => ({ before, after })),
    );
    const feasible = (links: typeof edges) =>
      orders.some((order) =>
        links.every((link) => order.indexOf(link.before) < order.indexOf(link.after)),
      );
    for (let mask = 0; mask < 64; mask++) {
      const existing = edges.filter((_, bit) => mask & (1 << bit));
      if (!feasible(existing)) continue;
      for (const primary of [undefined, ...existing]) {
        const lines = ids.map((line_id) => ({
          line_id,
          parent_id: primary?.before === line_id ? primary.after : null,
        }));
        const edits = existing.filter((link) => link !== primary);
        for (const before of ids)
          for (const after of ids) {
            const added = { before, after };
            const duplicate = existing.some(
              (link) => link.before === before && link.after === after,
            );
            expect(!dependencyProblem(lines, edits, before, after)).toBe(
              !duplicate && feasible([...existing, added]),
            );
          }
      }
    }
  });

  it('can re-add a removed comparison link without allowing a material loop', () => {
    const compared = [
      { line_id: 'A', parent_id: null, predecessors: ['B'] },
      { line_id: 'B', parent_id: null, predecessors: ['C'] },
      { line_id: 'C', parent_id: 'B', predecessors: [] },
    ];
    expect(dependencyProblem(compared, [], 'B', 'A')).toBe('');
    expect(dependencyProblem(compared, [{ before: 'B', after: 'A' }], 'A', 'C')).toMatch(/loop/);
    expect(dependencyProblem(compared, [], 'B', 'C')).toMatch(/loop/);
    expect(dependencyProblem(compared, [], 'C', 'B')).toMatch(/already linked/);
  });

  it('locates every booked date across week gaps and keeps private and selected slots separate', () => {
    for (const start of [
      '0001-01-01',
      '2027-12-28',
      '2028-02-26',
      '2028-03-10',
      '2028-11-03',
      '9999-12-24',
    ]) {
      const dates = Array.from({ length: 35 }, (_, index) => plusDays(start, index)).filter(
        Boolean,
      );
      for (const stride of [1, 3, 8, 17]) {
        const booked = dates.filter((_, index) => index % stride === 0);
        const second = booked.filter((_, index) => index % 2 === 0);
        const firm = [dates[0], dates[0], dates.at(-1)!];
        const run: ScheduleRun = {
          ...planningScenario,
          projection: {
            ...planningScenario.projection,
            reserved: { Press: firm },
            lines: [booked, second].map((days, index) => ({
              ...frame,
              line_id: String(index),
              center: center.name,
              timing: { ...frame.timing, booked: days },
            })),
          },
        };
        const result = calendarLoad(run);
        expect(result.selectedDays).toEqual(booked);
        const rows = [...result.loads.get(center.name)!.values()];
        expect(rows.reduce((sum, cell) => sum + cell.selected, 0)).toBe(
          booked.length + second.length,
        );
        expect(rows.reduce((sum, cell) => sum + cell.firm, 0)).toBe(3);
        for (const date of dates) {
          const view = capacityWindow(date, result.selectedDays);
          expect(view.days[0]).toBe(date);
          expect(new Set(view.days).size).toBe(view.days.length);
          const prior = booked.filter((d) => d < date).at(-1);
          if (prior) expect(capacityWindow(view.previous!, booked).days).toContain(prior);
          else expect(view.previous).toBeUndefined();
          expect(view.next).toBe(booked.find((d) => d > view.days.at(-1)!));
          expect(view.includesWork).toBe(booked.some((d) => view.days.includes(d)));
        }
      }
    }
    expect(plusDays('9999-12-31', 1)).toBe('');
    expect(plusDays('0001-01-01', -1)).toBe('');
    expect(plusDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('shows closures on the correct weekday for all 127 nonempty seven-day calendars', () => {
    const dates = [
      '2028-02-28',
      '2028-02-29',
      '2028-03-01',
      '2028-03-02',
      '2028-03-03',
      '2028-03-04',
      '2028-03-05',
    ];
    for (let mask = 1; mask < 128; mask++) {
      const weekdays = dates.map((_, i) => i + 1).filter((n) => mask & (1 << (n - 1)));
      for (let closure = -1; closure < 7; closure++) {
        const rule = { ...center, weekdays, closed: closure < 0 ? [] : [dates[closure]] };
        const actual = dates.map((date) => closedOn(rule, date));
        expect(actual).toEqual(dates.map((_, i) => i === closure || !(mask & (1 << i))));
      }
    }
  });

  it('renaming centers and removing unrelated work preserve explicit part choices and zero-day leads', () => {
    const other: WorkCalendar = { ...center, name: 'Weld' };
    for (const days of [0, 1, 3650])
      for (const action of ['make', 'job', 'buy', 'covered'] as const) {
        const order = planningScenario.projection.sources[0];
        const selected = { ...seal, action, demand_id: 'keep', line_id: 'keep/1' };
        const draft: ScheduleDraft = {
          demand_ids: [order.demand_id, 'keep'],
          calendars: [other],
          rules: [
            { part_number: seal.part_number, days },
            { part_number: frame.part_number, center: 'Weld' },
          ],
          dependencies: [{ before: frame.line_id, after: selected.line_id }],
        };
        const original = JSON.stringify(draft);
        const applied = calendarDraft(draft, center, [selected, selected, frame]);
        expect(applied.rules).toHaveLength(2);
        const renamed = calendarDraft(applied, { ...center, name: 'Form' }, [], 'Press');
        expect(renamed.rules.find((rule) => rule.part_number === frame.part_number)?.center).toBe(
          'Weld',
        );
        const remaining = choiceDraft(renamed, order, [frame, selected]);
        expect(remaining.rules).toHaveLength(1);
        expect(remaining.rules?.[0].center).toBe(
          ['make', 'job'].includes(action) ? 'Form' : undefined,
        );
        expect(remaining.dependencies).toEqual([]);
        expect(calendarDraft(remaining, null, [], 'Form').rules).toEqual([
          { part_number: seal.part_number, days },
        ]);
        expect(JSON.stringify(draft)).toBe(original);
      }
  });

  it('labels conflicts and off-screen work without hiding the busy-date shortcut or existing controls', () => {
    const draft = { ...planningScenario.draft, calendars: [center] };
    const run = {
      ...planningScenario,
      draft,
      projection: {
        ...planningScenario.projection,
        business_date: '2027-01-04',
        reserved: { Press: ['2027-01-04', '2027-01-04', '2027-01-04'] },
        lines: [
          {
            ...frame,
            center: 'Press',
            timing: { ...frame.timing, booked: ['2027-03-04'], capacity_wait: 2, days_late: 1 },
          },
        ],
      },
    };
    const html = renderToStaticMarkup(
      createElement(PlanningCenters, { run, draft, update: noop, inspect: noop }),
    );
    for (const label of [
      'Next scheduled work · 2027-03-04',
      'Over capacity',
      'Show jobs',
      'Waiting for a slot (1)',
      'Finishing late (1)',
      '1 day late',
      'Edit calendar for Press',
      'Remove center Press',
      'Week starting',
      'Previous week',
      'Next week',
      'Back to plan start',
    ])
      expect(html).toContain(label);
  });
});
