import { afterEach, expect, it, vi } from 'vitest';
import { dispatchCaptions, dispatchLessons } from './dispatchLessons';
import { createDispatchFixture, guideJobId } from '../../../tests/e2e/dispatchFixture';
import { sidecarCall } from '../../hooks/useSidecar';
import { context } from '../reportTestFixtures';
import { DispatchSession } from '../dispatchSession';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
afterEach(() => {
  vi.resetAllMocks();
});

function demo(mode: 'ready' | 'release' | 'review') {
  const fixture = createDispatchFixture(mode);
  vi.mocked(sidecarCall).mockImplementation(async (method, params = {}) => {
    expect(method).toBe('service.http');
    const { status, data } = fixture(
      String(params.path),
      String(params.body),
      String(params.commandId),
    );
    return {
      status,
      bodyBase64: btoa(JSON.stringify(data)),
      headers: { 'Content-Type': 'application/json' },
    };
  });
  return new DispatchSession(context, true, null, () => {
    throw new Error('Unexpected identity change');
  });
}

it('retains searchable steps and readable captions without requiring a local movie', () => {
  expect(dispatchLessons.filter((lesson) => 'kind' in lesson)).toHaveLength(1);
  const ids = dispatchLessons.map((lesson) => lesson.id);
  expect(ids).toEqual(Object.keys(dispatchCaptions));
  for (const lesson of dispatchLessons) {
    expect(lesson.page).toBe('dispatch');
    expect(lesson.steps.length).toBeGreaterThanOrEqual(3);
    expect(lesson.terms.length).toBeGreaterThan(12);
    for (const related of lesson.related) expect(ids).toContain(related);
    const cues = dispatchCaptions[lesson.id];
    expect(cues.length).toBeGreaterThanOrEqual(4);
    expect(cues.length).toBeLessThanOrEqual(12);
    for (const caption of cues) expect(caption.length).toBeLessThan(130);
  }
});

it('follows the station example through the actual client with five and then three good pieces', async () => {
  const page = demo('ready');
  await page.list();
  expect(page.getSnapshot().queue?.items[0].job_id).toBe(guideJobId);
  await page.lookup(guideJobId);
  expect(page.getSnapshot().job?.source.components[0].quantity).toBe('16');
  await page.change({ kind: 'start', operation_id: 1, phase: 'run' });
  await page.change({ kind: 'report', operation_id: 1, good: '5' });
  expect(page.getSnapshot().job?.operations[0].progress.remaining).toBe('3');
  await page.change({ kind: 'pause', operation_id: 1, reason: 'Break' });
  expect(page.getSnapshot().job?.operations[0].can_resume).toBe(true);
  await page.change({ kind: 'resume', operation_id: 1, phase: 'run' });
  await page.change({ kind: 'finish', operation_id: 1, good: '3' });
  expect(page.getSnapshot().job).toMatchObject({
    status: 'awaiting_approval',
    version: '6',
    timing: { labor_seconds: 1500 },
  });
});

it('reviews a source before releasing a job to the named employee', async () => {
  const page = demo('release');
  await page.list();
  expect(page.getSnapshot().queue?.items).toEqual([]);
  await page.sources();
  const { items, employees, generation_id, policy_revision } = page.getSnapshot().sources!;
  const { part_number, demand_id, requested_on, quantity } = items[0];
  await page.preview({
    part_number,
    demand_id,
    generation_id,
    policy_revision,
    quantity: quantity!,
    required_on: requested_on!,
    build_on: '2026-10-14',
  });
  expect(page.getSnapshot().review?.preview.source.revision).toBe('C');
  const worker = employees.find((person) => person.name === 'Casey Reed')!;
  await page.release({
    revision: '1',
    operations: [
      {
        name: 'Assemble',
        worker_sids: [worker.sid],
        work_center: 'Bench 2',
        instruction: 'Check both mounting holes.',
      },
    ],
  });
  expect(page.getSnapshot().job?.operations[0]).toMatchObject({
    assigned: false,
    progress: { worker_sids: [worker.sid] },
  });
  await page.list({ scope: 'team' });
  expect(page.getSnapshot().queue?.items[0].job_id).toBe(guideJobId);
});

it('preserves the original labor interval while approving the corrected time', async () => {
  const page = demo('review');
  await page.list();
  expect(page.getSnapshot().queue?.items).toEqual([]);
  await page.list({ scope: 'team' });
  expect(page.getSnapshot().queue?.items[0].status).toBe('correction_review');
  await page.lookup(guideJobId);
  const original = page.getSnapshot().job!.sessions[0];
  expect(original.worked_seconds).toBe(1800);
  await page.change({
    kind: 'accept',
    request_version: '4',
    reason: 'Confirmed break with station lead',
  });
  expect(page.getSnapshot().job?.sessions[0]).toEqual({ ...original, worked_seconds: 1200 });
  await page.change({ kind: 'approve' });
  expect(page.getSnapshot().job).toMatchObject({
    status: 'approved',
    timing: { elapsed_seconds: 2100, labor_seconds: 1200 },
  });
});
