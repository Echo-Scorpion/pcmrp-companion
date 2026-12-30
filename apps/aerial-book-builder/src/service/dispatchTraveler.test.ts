import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DispatchTraveler } from './DispatchTraveler';
import { DispatchJobPanel } from './DispatchJobPanel';
import { DispatchSession } from './dispatchSession';
import { DispatchDraft, DispatchDraftContext } from './dispatchDraft';
import { DispatchReleasePanel } from './DispatchReleasePanel';
import { InventorySession } from './inventorySession';
import EmployeeWork, { DispatchQueuePanel } from './EmployeeWork';
import { CompanyNavigation } from './companyLinks';
import type { DispatchJob, DispatchQueue, UserAccessResponse } from './generated/types.gen';
import { inventoryBasis } from './reportTestFixtures';
import { UserAccessContext } from './userAccess';

function example(): DispatchJob {
  return {
    job_id: 'WO-ABCDEF0123456789',
    version: '10',
    contract: 'companion-v1',
    supervisor: true,
    as_of: '2026-12-22T08:00:00Z',
    context: {
      instance_id: '11111111-1111-4111-8111-111111111111',
      actor_sid: 'S-1-5-21-1-2-3-1001',
    },
    released_at: '2026-12-22T07:00:00Z',
    released_by: 'Shift lead',
    employee: { sid: 'S-1-5-21-1-2-3-1001', name: 'Shift lead' },
    before_version: null,
    finished_at: null,
    approved_at: null,
    status: 'active',
    pending_version: null,
    earlier: null,
    source: {
      generation_id: 'a'.repeat(64),
      captured_at: '2026-12-21T22:30:00Z',
      policy_revision: '1',
      bom_fingerprint: 'b'.repeat(64),
      part_number: 'UTLN-TEST',
      description: 'Assembly',
      revision: 'B',
      build_on: '2026-12-22',
      required_on: '2026-12-24',
      quantity: '8',
      unit: 'EA',
      demand: {
        demand_id: 'demand:SO1:UTLN-TEST:1',
        sales_order: 'SO1',
        description: 'Assembly',
        part_number: 'UTLN-TEST',
        serial: 'U-7',
        requested_on: '2026-12-26',
        quantity: '10',
      },
      components: [
        {
          part_number: 'TUBE',
          line_id: 's-1',
          item_number: '10',
          description: 'Tube',
          quantity: '12.5',
          unit: 'FT',
          per_assembly: '1.5625',
          effective_from: null,
          effective_to: null,
          instruction: 'Deburr',
        },
      ],
      native_comments: ['Use fixture 4'],
    },
    routing_revision: 'SHOP-07',
    operations: [
      {
        name: 'Inspect',
        work_center: 'QC',
        instruction: 'Verify left-hole spacing',
        line_ids: ['s-1'],
        depends_on: [],
        assigned: true,
        working: false,
        can_resume: false,
        active_count: 1,
        original_workers: [],
        progress: {
          operation_id: 1,
          status: 'active',
          worker_sids: [],
          active_sids: [],
          paused_sids: [],
          remaining: '3',
          in_process: '2',
          unresolved_scrap: '1',
          scrap: '1',
          good: '5',
          rework: '0',
          replacements: '0',
          blocker: null,
          finished_at: null,
          labor_seconds: 160,
        },
      },
    ],
    employees: [{ sid: 'S-1-5-21-1-2-3-1002', name: 'Private employee' }],
    timing: {
      active_seconds: 160,
      labor_seconds: 160,
      elapsed_seconds: 3600,
      setup_seconds: 0,
      run_seconds: 160,
      rework_seconds: 0,
      inspection_seconds: 0,
      waiting_seconds: 3440,
    },
    sessions: [],
    events: [],
    qr_rows: ['101', '010', '101'],
  };
}

it('prints a lookup-only traveler with the released BOM, instructions and routing, without individual time or credentials', () => {
  const job = example();
  const sheet = renderToStaticMarkup(createElement(DispatchTraveler, { job }));
  const text = sheet.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  for (const label of [
    job.job_id,
    'UTLN-TEST',
    'Revision B',
    'SHOP-07',
    'SO1',
    'U-7',
    '2026-12-24',
    '12.5 FT',
    'TUBE',
    'Use fixture 4',
    'QC',
    'Deburr',
  ])
    expect(text).toContain(label);
  expect(text.split('Verify left-hole spacing')).toHaveLength(2);
  expect(text.split('Deburr')).toHaveLength(2);
  expect(text.indexOf('Deburr')).toBeLessThan(text.indexOf('Direct components'));
  expect(sheet).not.toMatch(/Private employee|S-1-|<button|<input|<script/);
  expect(sheet).toContain('<svg');
  const fallback = renderToStaticMarkup(
    createElement(DispatchTraveler, { job: { ...job, qr_rows: [] } }),
  );
  expect(fallback).toContain(job.job_id);
  expect(fallback).not.toContain('<svg');
});

function panel(job: DispatchJob, stale = false) {
  const page = new DispatchSession(job.context, job.supervisor, null, () => {});
  return renderToStaticMarkup(createElement(DispatchJobPanel, { job, page, stale }));
}

it('shows the eight-piece handoff and gates replacement, reassignment and approval controls by role', () => {
  const job = example();
  const html = panel(job);
  expect(html).toContain('Authorize replacement');
  expect(html).toContain('Change assignment');
  expect(html).toContain('Start operation');
  expect(html).toContain('Print traveler');
  expect(html).toContain('<dt>Good</dt><dd>5</dd>');
  expect(html).toContain('<dt>In process</dt><dd>2</dd>');
  expect(html).toContain('<dt>Scrap</dt><dd>1</dd>');
  expect(html).toContain('<dt>Still needed</dt><dd>3</dd>');
  expect(html).not.toContain('Approve completion');
  job.supervisor = false;
  const step = job.operations[0];
  step.working = true;
  const operator = panel(job);
  expect(operator).toContain('Pause my clock');
  expect(operator).toContain('Block operation');
  expect(operator).toContain('Record quantities');
  expect(operator).toContain('Finish operation');
  expect(operator).not.toMatch(/Authorize replacement|Change assignment|Private employee/);
  step.working = false;
  step.assigned = false;
  const unassigned = panel(job);
  expect(unassigned).not.toContain('Start operation');
  expect(unassigned).toContain('Only the assigned employees');
  job.status = 'awaiting_approval';
  step.progress.finished_at = job.as_of;
  step.progress.status = 'finished';
  expect(panel(job)).not.toContain('Approve completion');
  job.supervisor = true;
  expect(panel(job)).toContain('Approve completion');
  expect(panel(job, true)).toContain('Refresh this job before making another entry');
});

it('displays the assigned crew choices and operation instructions only after reviewing the retained source', () => {
  const job = example();
  const page = new DispatchSession(job.context, true, null, () => {});
  const { source, employees, context } = job;
  const {
    generation_id,
    policy_revision,
    captured_at,
    part_number,
    quantity,
    required_on,
    build_on,
  } = source;
  const sources = {
    generation_id,
    policy_revision,
    captured_at,
    context,
    employees,
    total: 1,
    items: [source.demand],
  };
  const packet = { job_id: 'd'.repeat(32), part_number, qty: 8, business_date: build_on };
  const props = { page, sources, query: {}, packet };
  const before = renderToStaticMarkup(
    createElement(DispatchReleasePanel, { ...props, review: null }),
  );
  expect(before).toContain('Review BOM');
  expect(before).not.toContain('Release to workers');
  expect(before).toContain(packet.job_id);
  const repeated = {
    ...sources,
    items: [1, 2].map((line) => ({
      ...source.demand,
      line_key: null,
      demand_id: 'demand:SO1:UTLN-TEST:' + line,
    })),
    total: 2,
  };
  const rows = renderToStaticMarkup(
    createElement(DispatchReleasePanel, {
      page,
      sources: repeated,
      query: {},
      review: null,
    }),
  );
  expect(rows).toContain('Select SO1 UTLN-TEST line 1');
  expect(rows).toContain('Select SO1 UTLN-TEST line 2');
  const review = {
    selection: {
      generation_id,
      policy_revision,
      part_number,
      quantity,
      required_on,
      build_on,
      demand_id: source.demand.demand_id,
    },
    preview: { context, source, already_released: '0', preview_id: 'f'.repeat(64) },
  };
  const after = renderToStaticMarkup(createElement(DispatchReleasePanel, { ...props, review }));
  expect(after).toContain('Workers for operation 1');
  expect(after).toContain('Private employee');
  expect(after).toContain('Deburr');
  expect(after).toContain('Operation instruction');
  expect(after).toMatch(/disabled=""[^>]*>Release to workers/);
  expect(after).not.toContain('I verified the shipment');
  const checked = {
    ...review,
    preview: { ...review.preview, shipment: { quantity: '3', job_ids: [job.job_id] } },
  };
  const matched = renderToStaticMarkup(
    createElement(DispatchReleasePanel, { ...props, review: checked }),
  );
  expect(matched).toContain('I verified the shipment');
  expect(matched).toContain('3 EA');
  expect(matched).toContain(job.job_id);
  expect(matched).toMatch(/disabled=""[^>]*>Release to workers/);
});

it('renders no queue or release actions at startup without a current signed-in account', () => {
  const session = new InventorySession(example().context.instance_id);
  expect(renderToStaticMarkup(createElement(EmployeeWork, { session, active: false }))).toBe('');
  const disconnected = renderToStaticMarkup(createElement(EmployeeWork, { session, active: true }));
  expect(disconnected).toContain('Sign in');
  expect(disconnected).not.toMatch(/<button|<input|Private employee|New release/);
});

it('keeps an authorized workspace mounted and inert offscreen, then drops it on lost access', () => {
  const source = inventoryBasis();
  const session = new InventorySession(source.context.instance_id);
  const access: UserAccessResponse = {
    context: source.context,
    role: source.role,
    contract: source.contract,
    permissions: {
      manage_users: false,
      manage_part_types: false,
      assign_part_types: false,
      submit_suggestions: false,
    },
    systems: { revision: '1', enabled: ['dispatch'], supervised: [] },
  };
  const shared = { ...session.getSnapshot(), online: true, access };
  session.getSource = () => source;
  session.getActorSid = () => source.context.actor_sid;
  session.getSnapshot = () => shared;
  const hidden = () =>
    renderToStaticMarkup(
      createElement(
        UserAccessContext.Provider,
        { value: access },
        createElement(EmployeeWork, { active: false, session }),
      ),
    );
  expect(hidden()).toContain('hidden="" inert=""');
  expect(hidden()).toContain('My Work content');
  shared.blocked = true;
  expect(hidden()).toBe('');
});

it('describes each visible queue operation and counts only this page’s blockers and dependencies', () => {
  const job = example();
  const statuses = ['ready', 'waiting', 'blocked', 'finished'] as const;
  for (const length of [0, 1, 2, 3, 49, 50])
    for (const offset of [0, 50])
      for (const supervisor of [true, false]) {
        const page = new DispatchSession(job.context, supervisor, null, () => {});
        const queue: DispatchQueue = {
          context: job.context,
          employee: job.employee,
          supervisor,
          as_of: job.as_of,
          more: length === 50,
          running_job: null,
          items: Array.from({ length }, (_, index) => ({
            job_id: 'WO-' + (offset + index).toString().padStart(16, '0'),
            version: job.version,
            part_number: job.source.part_number,
            revision: 'A',
            quantity: '8',
            unit: 'EA',
            remaining: '4',
            reference: 'SO1',
            running: false,
            required_on: job.source.required_on,
            operation: 'Inspect',
            work_center: 'QC',
            operation_id: (index % 4) + 1,
            status: index % 4 === 2 ? 'blocked' : 'active',
            blocker: index % 4 === 2 ? 'Missing gauge' : null,
            operation_status: statuses[index % 4],
          })),
        };
        const markup = renderToStaticMarkup(
          createElement(DispatchQueuePanel, {
            page,
            queue,
            query: { offset, scope: supervisor ? 'team' : 'mine' },
          }),
        );
        expect(markup.includes('All workers')).toBe(supervisor);
        const previous = markup.match(/<button([^>]*)>Previous 50<\/button>/);
        const next = markup.match(/<button([^>]*)>Next 50<\/button>/);
        expect(Boolean(previous)).toBe(Boolean(offset || queue.more));
        expect(Boolean(next)).toBe(Boolean(offset || queue.more));
        if (offset || queue.more) {
          expect(previous?.[1].includes('disabled')).toBe(!offset);
          expect(next?.[1].includes('disabled')).toBe(!queue.more);
        }
        if (!length) {
          expect(markup).not.toContain('Showing ');
          expect(markup).toContain(
            offset
              ? 'No more jobs'
              : supervisor
                ? 'No work has been released'
                : 'No open assignments',
          );
          continue;
        }
        expect(markup).toContain('Showing ' + (offset + 1) + '–' + (offset + length));
        const blocked = Math.floor((length + 1) / 4);
        const waiting = Math.floor((length + 2) / 4);
        expect(markup.includes('blocked step')).toBe(blocked > 0);
        if (blocked) expect(markup).toContain(' · ' + blocked + ' blocked step');
        expect(markup.includes('waiting for earlier steps')).toBe(waiting > 0);
        if (waiting) expect(markup).toContain(' · ' + waiting + ' waiting for earlier steps');
        const rows = markup.split('<tbody>')[1].split('</tbody>')[0].split('</tr>').slice(0, -1);
        expect(rows).toHaveLength(length);
        const references = new Set<string>();
        rows.forEach((row, index) => {
          const related = row.match(/aria-describedby="([^"]+)"/)?.[1] ?? '';
          expect(related).not.toBe('');
          expect(row).toContain('id="' + related + '">' + ((index % 4) + 1) + '. Inspect');
          expect(row).toContain(queue.items[index].job_id);
          references.add(related);
        });
        expect(references.size).toBe(length);
      }
});

it('selects recorded time by employee on a shared stop for every worker and clock order', () => {
  const workers = [1, 2, 3].map((i) => ({
    sid: 'S-1-5-21-1-2-3-100' + (i + 2),
    name: 'Worker ' + i,
  }));
  for (const worker of workers)
    for (const first of workers)
      for (const reverse of [false, true]) {
        const job = example();
        job.pending_version = job.version;
        job.status = 'correction_review';
        const rest = workers.filter((w) => w !== first);
        job.sessions = [first, ...(reverse ? rest.reverse() : rest)].map((employee) => ({
          employee,
          operation_id: 1,
          phase: 'run',
          started_at: job.released_at,
          ended_at: job.as_of,
          stop_version: '4',
          worked_seconds: (workers.indexOf(employee) + 1) * 600,
        }));
        job.events = [
          {
            version: job.version,
            at: job.as_of,
            actor: { sid: 'S-1-5-21-1-2-3-1006', name: 'Other supervisor' },
            action: {
              kind: 'correct',
              target_version: '4',
              employee_sid: worker.sid,
              worked_seconds: 900,
              reason: 'Verified break',
            },
            decision: null,
            effective_output: null,
          },
        ];
        const review = panel(job).split('Decision reason')[0];
        expect(review).toContain(
          worker.name + ' · Step 1 · 00:' + (workers.indexOf(worker) + 1) + '0:00 recorded',
        );
        expect(review).toContain('00:15:00 worked');
        for (const other of workers) if (other !== worker) expect(review).not.toContain(other.name);
      }
});

it('identifies the corrected worker when a block closed multiple clocks at the same entry', () => {
  const job = example();
  const first = { sid: 'S-1-5-21-1-2-3-1003', name: 'First worker' };
  const second = { sid: 'S-1-5-21-1-2-3-1004', name: 'Second worker' };
  job.pending_version = job.version;
  job.status = 'correction_review';
  job.sessions = [first, second].map((employee, index) => ({
    employee,
    operation_id: 1,
    phase: 'run',
    started_at: job.released_at,
    ended_at: job.as_of,
    stop_version: '4',
    worked_seconds: (index + 1) * 600,
  }));
  job.events = [
    {
      version: job.version,
      at: job.as_of,
      actor: { sid: 'S-1-5-21-1-2-3-1005', name: 'Other supervisor' },
      action: {
        kind: 'correct',
        target_version: '4',
        employee_sid: second.sid,
        worked_seconds: 900,
        reason: 'Verified break',
      },
      decision: null,
      effective_output: null,
    },
  ];
  const review = panel(job).split('Decision reason')[0];
  expect(review).toContain('Second worker · Step 1 · 00:20:00 recorded');
  expect(review).not.toContain('First worker');
  expect(review).toContain('00:15:00 worked');
});

it('shows the bookmarked operation with related work available only while visible', () => {
  const job = example();
  const first = job.operations[0];
  job.operations.push({ ...first, name: 'Pack', progress: { ...first.progress, operation_id: 2 } });
  const page = new DispatchSession(job.context, true, null, () => {});
  const session = new InventorySession(job.context.instance_id);
  const render = (active: boolean) =>
    renderToStaticMarkup(
      createElement(
        CompanyNavigation.Provider,
        {
          value: { current: 'dispatch', enabled: ['dispatch', 'picking'], session, open: () => {} },
        },
        createElement(DispatchJobPanel, { job, page, active, stale: false, preferred: 2 }),
      ),
    );
  expect(render(false)).not.toContain('Pick materials');
  const back = render(true);
  expect(back).toContain('Related work for 2 · Pack');
  expect(back).toContain('Pick materials');
  expect(back).toContain('aria-pressed="true"><strong>2. Pack</strong>');
});

it('restores the worker’s selected operation and unsaved fields only from its bound draft', () => {
  const job = example();
  const first = job.operations[0];
  job.operations.push({
    ...first,
    working: true,
    name: 'Pack',
    progress: { ...first.progress, operation_id: 2 },
  });
  const page = new DispatchSession(job.context, true, null, () => {});
  const render = (draft: DispatchDraft) =>
    renderToStaticMarkup(
      createElement(
        DispatchDraftContext.Provider,
        { value: draft },
        createElement(DispatchJobPanel, { job, page, stale: false, preferred: 1 }),
      ),
    );
  const draft = new DispatchDraft(job.version);
  draft.write('operation', 2);
  draft.write('reason', 'Damaged crate', 2);
  draft.write('counts', { good: '1.5', scrap: '0.5', rework: '0' }, 2);
  draft.write('handoff', 'Shift B', 2);
  const restored = render(draft);
  expect(restored).toContain('aria-pressed="true"><strong>2. Pack</strong>');
  for (const value of ['Damaged crate', '1.5', '0.5', 'Shift B'])
    expect(restored).toContain('value="' + value + '"');
  expect(render(new DispatchDraft(job.version))).not.toMatch(/Damaged crate|Shift B/);
});
