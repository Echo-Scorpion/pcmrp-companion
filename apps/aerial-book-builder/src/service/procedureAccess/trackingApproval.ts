import type { SopTrackingReview } from '../generated/types.gen';

export function trackingApproval(plan: SopTrackingReview | null | undefined, checked: string) {
  if (!plan) return {};
  if (!checked || checked !== plan.confirmation) return null;
  return { reviewed_tracking: checked };
}
