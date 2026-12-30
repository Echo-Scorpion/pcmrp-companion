import { describe, expect, it, vi } from 'vitest';
import { planningLessons, planningCaptions } from './planningLessons';
import { planningGuideFixture } from '../../../tests/e2e/planningGuideFixture';
import { sidecarCall } from '../../hooks/useSidecar';
import { scheduleClient } from '../scheduleClient';
import { calendarDraft } from '../planningDraft';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const signal = new AbortController().signal;
function fixture() {
  const reply = planningGuideFixture();
  vi.mocked(sidecarCall).mockImplementation(async (method, params) => {
    if (method !== 'service.http') throw Error('Unexpected test transport');
    const result = reply(
      String(params?.path),
      String(params?.body),
      String(params?.commandId ?? ''),
    );
    return {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
      bodyBase64: btoa(JSON.stringify(result.data)),
    };
  });
  return scheduleClient(context, () => {
    throw Error('Unexpected identity change');
  });
}

describe('Planning tutorials', () => {
  it('provides one searchable overview and short matching captions for every lesson', () => {
    expect(Object.keys(planningCaptions)).toEqual(planningLessons.map((lesson) => lesson.id));
    expect(planningLessons.filter((lesson) => 'kind' in lesson)).toHaveLength(1);
    for (const lesson of planningLessons) {
      expect(lesson.page).toBe('planning');
      expect(lesson.steps.length).toBeGreaterThanOrEqual(3);
      expect(lesson.terms.length).toBeGreaterThan(15);
      const cues = planningCaptions[lesson.id];
      expect(cues.length).toBeGreaterThanOrEqual(4);
      expect(cues.length).toBeLessThanOrEqual(12);
      expect(cues.every((cue) => cue.length > 0 && cue.length < 130)).toBe(true);
    }
  });
  it('responds to the guided calendar and receipt edits without changing the starting data', async () => {
    const client = fixture();
    const page = await client.sources({}, signal);
    const draft = { demand_ids: [page.projection.sources[0].demand_id] };
    const initial = await client.preview(page, draft, signal);
    const lines = initial.projection.lines!;
    expect(lines[0].timing.finite_finish).toBeNull();
    const assigned = calendarDraft(
      draft,
      {
        name: 'Frame bench',
        owner: 'Assembly',
        capacity: 1,
        weekdays: [1, 2, 3, 4, 5],
        closed: [],
      },
      lines,
    );
    const withBench = await client.preview(page, assigned, signal);
    expect(withBench.projection.lines![0].timing.booked).toEqual(['2027-01-08', '2027-01-11']);
    const movement = {
      supply_id: 'PO 812 / 1',
      quantity: '6',
      available_on: '2027-01-04',
      keep_balance: true,
    };
    const earlier = await client.preview(page, { ...draft, deliveries: [movement] }, signal);
    expect(earlier.projection.impacts?.[0].next_receipt).toBe('2027-01-04');
    expect(earlier.projection.lines![0].timing.forward_finish).toBe('2027-01-05');
    expect(
      (await client.preview(page, draft, signal)).projection.lines![0].timing.forward_finish,
    ).toBe('2027-01-11');
  });
  it('reopens a single example revision, with no retained state on the next page', async () => {
    const client = fixture();
    const page = await client.sources({}, signal);
    const draft = { demand_ids: [page.projection.sources[0].demand_id] };
    const run = await client.preview(page, draft, signal);
    const result = await client.change(
      {
        action: 'save',
        name: 'Frame arrival',
        reason: 'Confirm the bench calendar with Assembly',
        draft: run.draft,
        preview_id: run.preview_id,
        expected_revision: '0',
        scenario_id: null,
      },
      signal,
    );
    const record = await client.open(result.scenario_id, signal, '1');
    expect(record.history[0].reason).toBe('Confirm the bench calendar with Assembly');
    expect((await client.list(0, signal)).entries[0]).toEqual(record.entry);
    expect((await fixture().list(0, signal)).entries).toEqual([]);
  });
});
