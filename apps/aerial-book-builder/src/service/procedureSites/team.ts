import type { SopSiteSelection, SopSiteTeam } from '../generated/types.gen';
import type { UiKey } from '../interfaceLanguage';

const difference = (left: string[], right: string[]) => {
  const seen = new Set(right);
  return left.filter((value) => !seen.has(value));
};

export function teamChanges(old: SopSiteSelection, next: SopSiteSelection) {
  return {
    added: difference(next.members, old.members),
    removed: difference(old.members, next.members),
    addedTags: difference(next.tags, old.tags),
    removedTags: difference(old.tags, next.tags),
  };
}

export function teamProblem(data: SopSiteTeam, next: SopSiteSelection): UiKey | '' {
  const choices = new Set(data.candidates.map((person) => person.sid));
  const members = new Set(next.members);
  if (
    members.size !== next.members.length ||
    next.members.some((id) => !choices.has(id)) ||
    data.protected.some((id) => !members.has(id))
  )
    return 'Choose only eligible readers and keep the required readers selected.';
  const folded = next.tags.map((tag) => tag.trim().normalize('NFC').toLowerCase());
  if (
    folded.length > 20 ||
    new Set(folded).size !== folded.length ||
    folded.some((tag) => !tag || tag.includes(',') || tag.length > 96)
  )
    return 'Use up to 20 different site tags. Enter each tag separately.';
  return '';
}

export function sameTeam(left: SopSiteTeam, right: SopSiteTeam) {
  return (
    left.site === right.site &&
    left.revision === right.revision &&
    left.fixed_readers === right.fixed_readers &&
    JSON.stringify(left.candidates) === JSON.stringify(right.candidates) &&
    JSON.stringify(left.current) === JSON.stringify(right.current) &&
    JSON.stringify(left.protected) === JSON.stringify(right.protected)
  );
}

export function matchesReview(data: SopSiteTeam, draft: SopSiteSelection, checked: SopSiteTeam) {
  const preview = checked.preview;
  const { added, removed } = teamChanges(data.current, draft);
  return (
    !!preview &&
    sameTeam(data, checked) &&
    !teamProblem(data, draft) &&
    preview.added === added.length &&
    preview.removed === removed.length &&
    /^[a-f0-9]{64}$/.test(preview.digest)
  );
}
