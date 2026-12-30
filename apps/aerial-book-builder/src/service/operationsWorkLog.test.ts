import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { createDispatchFixture, guideJobId } from '../../tests/e2e/dispatchFixture';
import { DispatchDraft, DispatchDraftContext } from './dispatchDraft';
import { DispatchActions } from './DispatchActions';
import { CrewPicker, DispatchReleasePanel, OperationLines } from './DispatchReleasePanel';
import { CorrectionReview, DispatchHistory } from './DispatchHistory';
import { DispatchSession } from './dispatchSession';
import type { DispatchJob } from './generated/types.gen';

function jobFixture() {
  const reply = createDispatchFixture()(
    '/dispatch/job',
    JSON.stringify({ job_id: guideJobId }),
    '',
  );
  expect(reply.status).toBe(200);
  return structuredClone(reply.data as DispatchJob);
}

function history(job: DispatchJob, draft: DispatchDraft) {
  const page = new DispatchSession(job.context, job.supervisor, null, () => {});
  return renderToStaticMarkup(
    createElement(
      DispatchDraftContext.Provider,
      { value: draft },
      createElement(DispatchHistory, { job, page, record: () => {} }),
    ),
  );
}

function canRequest(markup: string) {
  const button = markup.match(/<button[^>]*>Request correction<\/button>/)?.[0];
  expect(button).toBeDefined();
  return !button!.includes('disabled=');
}

it('keeps correction seconds inside the original interval across all submillisecond boundaries', () => {
  const job = jobFixture();
  const { employee } = job;
  // Adjacent UTC seconds. With an earlier fractional part on the stop
  // clock, the whole second has not yet elapsed, even across midnight.
  for (const start of ['000000', '000001', '000999', '001000', '100999', '999999']) {
    for (const stop of ['000000', '000001', '000999', '001000', '100999', '999999']) {
      job.sessions = [
        {
          employee,
          operation_id: 1,
          phase: 'run',
          stop_version: '3',
          worked_seconds: 0,
          started_at: '2026-10-14T23:59:59.' + start + 'Z',
          ended_at: '2026-10-15T00:00:00.' + stop + 'Z',
        },
      ];
      const draft = new DispatchDraft(job.version);
      draft.write('correction', { version: '3', employee: employee.sid });
      draft.write('seconds', '1', '3/' + employee.sid);
      draft.write('correctionReason', 'Review actual time', '3/' + employee.sid);
      const markup = history(job, draft);
      expect(canRequest(markup), start + ' to ' + stop).toBe(stop >= start);
      expect(markup).toContain('Use 0 through ' + (stop >= start ? '1' : '0') + ' seconds');
    }
  }
});

it('treats padded correction counts as the same output but preserves one millionth changes', () => {
  const job = jobFixture();
  for (const key of ['good', 'scrap', 'rework'] as const) {
    for (const whole of ['1', '2', '5']) {
      const counts = { good: '0', scrap: '0', rework: '0', [key]: whole };
      job.events = [
        {
          version: '3',
          at: job.as_of,
          actor: job.employee,
          decision: null,
          action: { kind: 'report', operation_id: 1, reason: 'Count', ...counts },
          effective_output: counts,
        },
      ];
      const draft = new DispatchDraft(job.version);
      draft.write('correction', { version: '3' });
      draft.write('correctionReason', 'Recount', 'entry/3');
      for (const suffix of ['.0', '.00', '.000000', '', '.000001']) {
        draft.write('corrected', { ...counts, [key]: whole + suffix }, 'entry/3');
        const markup = history(job, draft);
        expect(canRequest(markup), key + ' ' + whole + suffix).toBe(suffix === '.000001');
        if (suffix !== '.000001') expect(markup).toContain('Change at least one recorded quantity');
      }
    }
  }
});

it('matches the worker and interval at a shared stop even with duplicate names and reordered rows', () => {
  const job = jobFixture();
  const workers = [2110, 2111, 2112].map((id) => ({
    sid: 'S-1-5-21-1-2-3-' + id,
    name: 'Sam Reed',
  }));
  const targetVersion = '9007199254740993';
  job.version = job.pending_version = '9007199254740994';
  job.status = 'correction_review';
  job.employees = [job.employee, ...workers];
  const sessions = workers.map((employee, index) => ({
    employee,
    operation_id: 1,
    phase: 'inspection' as const,
    started_at: job.released_at,
    ended_at: '2026-10-14T15:00:00Z',
    stop_version: targetVersion,
    worked_seconds: 60 * (index + 1),
  }));
  for (const order of [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ]) {
    job.sessions = order.map((index) => sessions[index]);
    for (const [index, worker] of workers.entries()) {
      job.events = [
        {
          actor: worker,
          version: job.version,
          at: job.as_of,
          decision: null,
          effective_output: null,
          action: {
            kind: 'correct',
            target_version: targetVersion,
            employee_sid: worker.sid,
            worked_seconds: 30,
            reason: 'Break',
          },
        },
      ];
      const markup = renderToStaticMarkup(
        createElement(CorrectionReview, { job, record: () => {} }),
      );
      expect(markup).toContain(
        'Sam Reed · employee ' + (2110 + index) + ' · Step 1 · 00:0' + (index + 1) + ':00 recorded',
      );
    }
    const rows = history(job, new DispatchDraft(job.version));
    const labels = Array.from(rows.matchAll(/aria-label="(Correct time for [^"]+)"/g), (m) => m[1]);
    expect(new Set(labels).size).toBe(workers.length);
    expect(rows).not.toContain('S-1-5-21');
  }
});

it('never offers a second clock when an assigned worker opens another step on the same job', () => {
  for (const activeId of [1, 2, 3]) {
    const job = jobFixture();
    const base = job.operations[0];
    job.operations = [1, 2, 3].map((operation_id) => ({
      ...base,
      name: 'Assembly ' + operation_id,
      working: operation_id === activeId,
      can_resume: operation_id === 2 && operation_id !== activeId,
      active_count: Number(operation_id === activeId),
      progress: {
        ...base.progress,
        operation_id,
        status: operation_id === activeId ? 'active' : operation_id === 2 ? 'paused' : 'ready',
      },
    }));
    job.status = 'active';
    for (const step of job.operations) {
      const panel = renderToStaticMarkup(
        createElement(DispatchActions, { job, step, record: () => {} }),
      );
      if (step.working) {
        expect(panel).toContain('Pause my clock');
        expect(panel).toContain('Finish operation also saves the new counts');
      } else {
        expect(panel).not.toMatch(/Start operation|Resume operation/);
        expect(panel).toContain('Your clock is running on step ' + activeId);
      }
    }
  }
});

it('limits a packet release to the open sales quantity before requesting a BOM review', () => {
  const job = jobFixture();
  const { source, context, employees } = job;
  const page = new DispatchSession(context, true, null, () => {});
  for (const available of [1, 10, 1000]) {
    const demand = { ...source.demand, quantity: String(available) + '.000000' };
    const sources = {
      generation_id: source.generation_id,
      policy_revision: source.policy_revision,
      captured_at: source.captured_at,
      context,
      employees,
      total: 1,
      items: [demand],
    };
    for (const qty of [0, available - 0.000001, available, available + 0.000001]) {
      const packet = {
        job_id: 'a'.repeat(32),
        part_number: source.part_number,
        business_date: source.build_on,
        qty,
      };
      const markup = renderToStaticMarkup(
        createElement(DispatchReleasePanel, { page, sources, query: {}, packet, review: null }),
      );
      const button = markup.match(/<button[^>]*>Review BOM<\/button>/)?.[0];
      expect(button).toBeDefined();
      expect(!button!.includes('disabled='), String(qty)).toBe(qty > 0 && qty <= available);
      if (qty > available) expect(markup).toContain('exceeds the open quantity');
    }
  }
});

it('leaves every checked worker and BOM occurrence removable at both routing limits', () => {
  const job = jobFixture();
  const people = Array.from({ length: 26 }, (_, i) => ({
    sid: 'S-1-5-21-1-2-3-' + (3000 + i),
    name: 'Worker ' + i,
  }));
  const components = Array.from({ length: 202 }, (_, i) => ({
    ...job.source.components[0],
    line_id: 'line-' + i,
  }));
  const checked = (html: string) =>
    Array.from(html.matchAll(/<input[^>]*type="checkbox"[^>]*>/g), (match) => match[0]);
  for (const reverse of [true, false]) {
    for (const gap of [0, 1, 2]) {
      const workers = people.slice(0, 24 - gap).map((p) => p.sid);
      const items = components.slice(0, 200 - gap).map((c) => c.line_id);
      const crew = reverse ? [...people].reverse() : people;
      const lines = reverse ? [...components].reverse() : components;
      const staff = checked(
        renderToStaticMarkup(
          createElement(CrewPicker, {
            people: crew,
            selected: workers,
            change: () => {},
            label: 'Crew',
          }),
        ),
      );
      const html = renderToStaticMarkup(
        createElement(OperationLines, { components: lines, selected: items, change: () => {} }),
      );
      const materials = checked(html);
      expect(materials).toHaveLength(lines.length);
      expect(staff).toHaveLength(crew.length);
      for (const [index, box] of staff.entries()) {
        const chosen = workers.includes(crew[index].sid);
        expect(box.includes('checked=')).toBe(chosen);
        expect(box.includes('disabled=')).toBe(!chosen && gap === 0);
      }
      for (const [index, box] of materials.entries()) {
        const chosen = items.includes(lines[index].line_id);
        expect(box.includes('checked=')).toBe(chosen);
        expect(box.includes('disabled=')).toBe(!chosen && gap === 0);
      }
      expect(html.includes('Clear one to select another')).toBe(gap === 0);
      expect(html).toContain('Line 202 · 10 FAB-001');
    }
  }
});
