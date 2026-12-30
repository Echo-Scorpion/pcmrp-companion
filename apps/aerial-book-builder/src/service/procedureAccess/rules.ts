import type { UiText } from '../interfaceLanguage';
import { formatUi, UiFailure } from '../interfaceLanguage/issue';
import type { SopAccessPreview, SopPerson, SopReadGroup, SopReadPolicy } from '../generated';

const fold = (value: string) => value.trim().toLowerCase().normalize('NFC');
function labelKey(value: string, folder: boolean) {
  return folder ? value.split('/').map(fold).filter(Boolean).join('/') : fold(value);
}

export function labelsFor(available: string[], selected: string[], folder = false) {
  const result = new Map<string, string>();
  // Preserve the location of a choice when it is checked, including legacy spellings.
  for (const value of [...available, ...selected]) result.set(labelKey(value, folder), value);
  return [...result.values()];
}

export function emptyGroup(): SopReadGroup {
  return { name: '', folders: [], tags: [], members: [] };
}

export function addEligibleReaders(group: SopReadGroup, cardReaders: SopPerson[]) {
  const eligible = new Set(cardReaders.map(({ sid }) => sid));
  return [
    ...new Set([
      ...(group.kanban_members ?? []),
      ...(group.members ?? []).filter((sid) => eligible.has(sid)),
    ]),
  ];
}

export function policyKey(value: SopReadPolicy) {
  return JSON.stringify({
    reader_print: value.reader_print ?? true,
    require_tags: !!value.require_tags,
    hold_unassigned: !!value.hold_unassigned,
    pause_changed_links: !!value.pause_changed_links,
    sites: (value.sites ?? [])
      .map(
        ({
          name,
          members = [],
          supervisors = [],
          managers = [],
          eligible_readers = [],
          reader_tags,
          tags = [],
        }) => ({
          name: name.trim(),
          members: [...members].sort(),
          supervisors: [...supervisors].sort(),
          managers: [...managers].sort(),
          eligible_readers: [...eligible_readers].sort(),
          reader_tags: (reader_tags ?? [])
            .map(({ sid, tags: readerTags }) => ({ sid, tags: [...readerTags].sort() }))
            .sort((a, b) => a.sid.localeCompare(b.sid)),
          tags: [...tags].sort(),
        }),
      )
      .sort((a, b) => a.name.localeCompare(b.name)),
    routes: (value.routes ?? [])
      .map(
        ({
          name,
          site,
          folders = [],
          tags = [],
          required = [],
          independent = true,
          mode = 'all',
        }) => ({
          site: site ?? null,
          name: name.trim(),
          folders: [...folders].sort(),
          tags: [...tags].sort(),
          required: [...required].sort(),
          independent,
          mode,
        }),
      )
      .sort((a, b) => a.name.localeCompare(b.name)),
    groups: (value.groups ?? [])
      .map(
        ({
          name,
          site,
          folders = [],
          tags = [],
          members = [],
          kanban = false,
          kanban_members = [],
        }) => ({
          site: site ?? null,
          name: name.trim(),
          folders: [...folders].sort(),
          tags: [...tags].sort(),
          members: [...members].sort(),
          kanban,
          kanban_members: [...kanban_members].sort(),
        }),
      )
      .sort((a, b) => a.name.localeCompare(b.name)),
  });
}

export function readerLabels(people: SopPerson[]) {
  const counts = new Map<string, number>();
  for (const { name } of people) if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  return new Map(
    people.map(({ sid, name }) => [
      sid,
      name ? (counts.get(name) === 1 ? name : name + ' · ' + sid) : sid,
    ]),
  );
}

export function ruleError(
  policy: SopReadPolicy,
  people: SopPerson[],
  cardReaders?: SopPerson[] | null,
  t: UiText = (key) => key,
) {
  const names = new Set<string>();
  const allowed = new Set(people.map(({ sid }) => sid));
  const cardAllowed = cardReaders && new Set(cardReaders.map(({ sid }) => sid));
  let count = 0;
  for (const [i, { name, folders = [], tags = [], members = [], kanban, kanban_members = [] }] of (
    policy.groups ?? []
  ).entries()) {
    const key = fold(name);
    if (!key || name.trim().length > 96)
      return formatUi(t('Give group {index} a name up to 96 characters.'), { index: i + 1 });
    if (names.has(key)) return t('Choose a different name for each group.');
    names.add(key);
    if (!folders.length && !tags.length)
      return formatUi(t('{group} needs a folder or tag.'), { group: name });
    if (kanban && (!tags.length || tags.some((tag) => tag.length > 28 || tag.includes(','))))
      return formatUi(
        t(
          '{group} needs at least one Kanban tag. Use up to 28 characters for each tag and leave out commas.',
        ),
        { group: name },
      );
    if (
      (!kanban && kanban_members.length) ||
      (cardAllowed && kanban_members.some((sid) => !cardAllowed.has(sid)))
    )
      return formatUi(t('Remove unavailable Kanban readers from {group} before you review.'), {
        group: name,
      });
    if (kanban_members.length > 500)
      return formatUi(t('Choose up to 500 Kanban readers in {group}.'), { group: name });
    for (const items of [folders, tags]) {
      const keys = items.map((t) => labelKey(t, items === folders));
      if (keys.some((k) => !k) || items.some((i) => i.trim().length > 96))
        return formatUi(t('Check the folder or tag in {group}. Use up to 96 characters.'), {
          group: name,
        });
      if (keys.length !== new Set(keys).size)
        return formatUi(t('A folder or tag appears twice in {group}.'), { group: name });
      if (items.length > 20)
        return formatUi(t('Choose up to 20 folders and 20 tags in {group}.'), { group: name });
    }
    if (members.some((sid) => !allowed.has(sid)))
      return formatUi(t('Remove unavailable accounts from {group} before you review.'), {
        group: name,
      });
    if (members.length > 500)
      return formatUi(t('Choose up to 500 readers in {group}.'), { group: name });
    count += members.length + kanban_members.length;
  }
  if (count > 2000) return t('Choose up to 2,000 group memberships in all.');
  return '';
}

export function reviewReady(
  revision: string,
  current: string,
  preview: SopAccessPreview | null,
  reason: string,
  confirmedCards = false,
  confirmedApproval = false,
  confirmedSites = false,
  confirmedLinks = false,
) {
  return (
    revision === current &&
    !!preview &&
    (!preview.kanban_changed || confirmedCards) &&
    (!preview.approval_changed || confirmedApproval) &&
    (!preview.sites_changed || confirmedSites) &&
    (!preview.link_pause_changed || confirmedLinks) &&
    /^[a-f0-9]{64}$/.test(preview.digest) &&
    !!reason.trim() &&
    reason.trim().length <= 1200
  );
}

export function permittedCopies(flag?: boolean) {
  // Older services had no print rule. The service checks every Word request separately.
  if (flag === false)
    throw new UiFailure('This procedure is for on-screen use. Ask your supervisor for a copy.');
}
