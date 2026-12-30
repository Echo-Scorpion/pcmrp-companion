import { UiFailure } from '../interfaceLanguage/issue';
import { counter } from '../../lib/remoteProtocol';
import type { Original } from '../controlledClient';
import { sameControlledFile } from '../controlledModel';
import type { SkillsFilter } from '../skillsClient';
import type {
  ControlledDetail,
  SkillsItemLink,
  SkillsItemPreview,
  SkillsManual,
  SkillsTrainingItem,
  SopLink,
} from '../generated/types.gen';

type Source = { manual: SkillsManual } | { procedure: SopLink };
type OptionalManual = SkillsManual | undefined | null;
export function itemHistory(item: SkillsTrainingItem): SkillsFilter {
  return {
    skill_id: item.skill_id,
    ...(item.procedure_id ? { procedure_id: item.procedure_id } : {}),
  };
}
const changed =
  'The approved file or your access changed. Check the latest document in Training items.';

export function sameManual(a: OptionalManual, b: OptionalManual) {
  if (!a || !b) return !a && !b;
  return a.code === b.code && a.revision === b.revision && a.sha256 === b.sha256;
}

export function currentManual({ publication: p, definition: d }: ControlledDetail): SkillsManual {
  if (
    !d.file ||
    !/^[a-f0-9]{64}$/.test(d.file.sha256) ||
    p.kind === 'form' ||
    p.status !== 'current' ||
    p.withdrawn ||
    p.revision !== p.latest_revision ||
    !counter(p.revision) ||
    !/^[A-Z0-9][A-Z0-9_.-]{0,39}$/.test(p.code)
  )
    throw new UiFailure(changed);
  return { code: p.code, revision: p.revision, sha256: d.file.sha256 };
}

export async function readOriginal(
  source: SkillsManual,
  client: {
    valid: () => boolean;
    read: () => Promise<ControlledDetail>;
    original: (detail: ControlledDetail) => Promise<Original>;
  },
  signal: AbortSignal,
) {
  function live() {
    signal.throwIfAborted();
    if (!client.valid()) throw new UiFailure(changed);
  }
  async function latest() {
    live();
    const detail = await client.read();
    live();
    if (!sameManual(currentManual(detail), source)) throw new UiFailure(changed);
    return detail;
  }
  const before = await latest();
  const original = await client.original(before);
  if (!sameControlledFile(before.definition.file, original.file)) throw new UiFailure(changed);
  const after = await latest();
  if (
    !sameControlledFile(after.definition.file, original.file) ||
    before.definition.pages !== after.definition.pages
  )
    throw new UiFailure(changed);
  return { ...original, title: before.publication.title };
}

export function bindItem(item: SkillsTrainingItem, source: Source): SkillsItemLink {
  return {
    skill_id: item.skill_id,
    skill: item.skill,
    ...(item.procedure_id ? { previous_procedure_id: item.procedure_id } : {}),
    ...(item.manual ? { previous_manual: item.manual } : {}),
    ...source,
  };
}

export function reviewed(
  report: SkillsItemPreview | undefined | null,
  request: SkillsItemLink,
): report is SkillsItemPreview {
  const link = report?.link;
  return (
    !!report &&
    !!link &&
    link.skill_id === request.skill_id &&
    link.skill === request.skill &&
    (link.previous_procedure_id ?? null) === (request.previous_procedure_id ?? null) &&
    sameManual(link.previous_manual, request.previous_manual) &&
    sameManual(link.manual, request.manual) &&
    link.procedure?.procedure_id === request.procedure?.procedure_id &&
    link.procedure?.revision === request.procedure?.revision &&
    [report.targets, report.assessed, report.open_assignments].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) &&
    report.targets <= 3000 &&
    report.assessed <= report.targets &&
    report.open_assignments <= report.targets &&
    Array.isArray(report.courses) &&
    report.courses.length <= 100 &&
    report.targets + report.courses.length > 0 &&
    report.courses.every((c) => c.course_id && c.title && counter(c.revision)) &&
    new Set(report.courses.map((c) => c.course_id)).size === report.courses.length &&
    /^[a-f0-9]{64}$/.test(report.preview)
  );
}
