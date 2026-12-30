import type { SkillsPlan, SkillsPreview } from '../skillsClient';

// A fresh preview requires fresh consent, even if the same targets appear twice.
export function reviewedPlan(plan: SkillsPlan, preview?: SkillsPreview, approved?: SkillsPreview) {
  if (!preview || preview.problems.length) return undefined;
  const replaces = preview.targets.some((row) => row.previous_planned_on);
  if (replaces && approved !== preview) return undefined;
  return {
    ...plan,
    preview: preview.preview,
    ...(replaces ? { replace_individual_plans: true } : {}),
  };
}
