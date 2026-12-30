import type { SopReadPolicy, SopAccessReport } from '../generated/types.gen';
import type { UiText } from '../interfaceLanguage';

const fold = (name: string) => name.trim().toLowerCase().normalize('NFC');

export function siteRoot(folder?: string | null) {
  return folder?.split('/').map(fold).find(Boolean) ?? '';
}

export function destinationFolder(site: string, subfolder: string) {
  const segments = subfolder.trim() ? subfolder.split('/').map((s) => s.trim()) : [];
  if (
    !site ||
    segments.some((name) => !name || name === '.' || name === '..' || name.includes('\\'))
  )
    return '';
  const result = [site, ...segments].join(' / ');
  return result.length <= 96 ? result : '';
}

export function copyLocations(folder: string | null | undefined, sites?: string[] | null) {
  const key = siteRoot(folder);
  if (!sites || !sites.some((site) => fold(site) === key)) return [];
  return sites.filter((site) => fold(site) !== key);
}

type Staff = Pick<SopAccessReport, 'people' | 'reviewers' | 'site_admins'>;
export function siteError(policy: SopReadPolicy, staff: Staff, t: UiText = (key) => key) {
  const places = policy.sites ?? [];
  const readers = new Set(staff.people.map((person) => person.sid));
  const admins = new Set(staff.site_admins ?? []);
  const supervisors = new Set(
    (staff.reviewers ?? []).filter((person) => !admins.has(person.sid)).map((person) => person.sid),
  );
  const names = new Set<string>();
  let count = 0;
  for (const {
    name,
    members = [],
    supervisors: leads = [],
    managers = [],
    eligible_readers = [],
    reader_tags,
    tags = [],
  } of places) {
    const key = fold(name);
    if (!key || key === '.' || key === '..' || /[\\/]/.test(key) || name.trim().length > 96)
      return 'Name each site after one top-level folder, up to 96 characters.';
    if (names.has(key)) return 'Choose a different name for each site.';
    names.add(key);
    if (members.some((member) => !readers.has(member)))
      return 'Remove unavailable readers from ' + name + '.';
    if (leads.some((lead) => !supervisors.has(lead)))
      return (
        'Remove unavailable supervisors from ' + name + '. Administrators already have access.'
      );
    if (
      managers.some((id) => !leads.includes(id)) ||
      eligible_readers.some((id) => !readers.has(id))
    )
      return name + ' · ' + t('Check the selected site managers and eligible readers.');
    const slots = new Set([...members, ...eligible_readers]);
    if (slots.size > 500 || leads.length > 500)
      return 'Choose up to 500 readers and 500 supervisors in ' + name + '.';
    const limited = new Set<string>();
    for (const { sid, tags: allowed } of reader_tags ?? []) {
      if (
        limited.has(sid) ||
        !members.includes(sid) ||
        !allowed.length ||
        new Set(allowed.map(fold)).size !== allowed.length ||
        allowed.some((tag) => !tags.includes(tag))
      )
        return name + ' · ' + t('Check each reader’s selected tags.');
      limited.add(sid);
    }
    count += slots.size + leads.length;
    if (
      tags.length > 20 ||
      tags.some((tag) => !tag.trim() || tag.includes(',') || tag.length > 96) ||
      new Set(tags.map(fold)).size !== tags.length
    )
      return 'Choose up to 20 different tags for ' + name + '. Enter each tag separately.';
  }
  if (count > 2000) return 'Choose up to 2,000 site memberships in all.';
  for (const group of [...(policy.groups ?? []), ...(policy.routes ?? [])]) {
    if (!group.site) continue;
    const site = places.find((s) => fold(s.name) === fold(group.site!));
    if (!site) return 'Choose a current site for ' + group.name + ' or remove the rule.';
    if (group.folders?.some((path) => siteRoot(path) !== fold(site.name)))
      return 'Use only folders in ' + site.name + ' for ' + group.name + '.';
    if ('members' in group && group.members?.some((person) => !site.members?.includes(person)))
      return 'Select only readers from ' + site.name + ' for ' + group.name + '.';
    if ('kanban' in group && group.kanban)
      return 'Keep ' + group.name + ' global or switch off its Kanban sharing.';
  }
  for (const rule of policy.routes ?? []) {
    for (const site of places) {
      if (rule.site && fold(rule.site) !== fold(site.name)) continue;
      if (
        !rule.tags?.length &&
        !rule.folders?.some((folder) => siteRoot(folder) === fold(site.name))
      )
        continue;
      if (
        rule.required?.some((person) => !admins.has(person) && !site.supervisors?.includes(person))
      )
        return (
          rule.name +
          ' needs reviewers who supervise ' +
          site.name +
          '. Choose another reviewer or limit the rule to one site.'
        );
    }
  }
  return '';
}
