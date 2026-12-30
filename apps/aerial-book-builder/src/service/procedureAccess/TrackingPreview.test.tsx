import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SopTrackingReview } from '../generated/types.gen';
import { TrackingPreview } from './TrackingPreview';
import { trackingApproval } from './trackingApproval';

const plan: SopTrackingReview = {
  workers: [
    { sid: 'A1', name: 'River' },
    { sid: 'A2', name: 'River' },
  ],
  schedule: { first_on: '2030-04-01', due_time: '11:30', zone: 'UTC', remind_minutes: 0 },
  instruction: 'Bring the gauge',
  confirmation: 'a'.repeat(64),
  checks_per_worker: 1,
};

describe('upcoming checks on a procedure revision', () => {
  it('requires the current plan before approval and preserves unscheduled review commands', () => {
    expect(trackingApproval(undefined, '')).toEqual({});
    expect(trackingApproval(plan, '')).toBeNull();
    expect(trackingApproval(plan, 'b'.repeat(64))).toBeNull();
    expect(trackingApproval(plan, plan.confirmation)).toEqual({
      reviewed_tracking: plan.confirmation,
    });
  });

  it('identifies both employees and respects the exact due time and reminder', () => {
    const view = renderToStaticMarkup(<TrackingPreview plan={plan} />);
    for (const value of ['A1', 'A2', '11:30', 'UTC', 'At the deadline', 'Bring the gauge']) {
      expect(view).toContain(value);
    }
    const later = { ...plan, schedule: { ...plan.schedule, remind_minutes: 45 } };
    expect(renderToStaticMarkup(<TrackingPreview plan={later} />)).toContain('45 minutes before');
  });
});
