import { revisionName } from './bomRevisionLabel';
import type { BomAuditEvent, DesignSelection, EngineeringBom } from './generated/types.gen';

export function designSource(bom: EngineeringBom): DesignSelection {
  return {
    parent_part_number: bom.parent_part_number,
    source_revision: bom.source_revision,
    source_fingerprint: bom.source_fingerprint,
  };
}

export type Choice = DesignSelection & { working?: boolean };

type History = Pick<
  BomAuditEvent,
  'action' | 'revision' | 'source_revision' | 'saved_at' | 'revision_label'
>;

export function designRevisionOptions(
  loaded: EngineeringBom,
  working: EngineeringBom | undefined,
  events: readonly History[],
) {
  const options: { label: string; value: Choice }[] = [];
  const basis = designSource(loaded);
  if (!loaded.new_design)
    options.push({
      label: 'pc/MRP source · ' + (basis.source_revision || 'unspecified'),
      value: basis,
    });
  if (working && loaded.parent_part_number === working.parent_part_number) {
    options.push({
      label: 'Working copy in editor',
      value: { ...designSource(working), working: true },
    });
  }
  if (loaded.draft) {
    options.push({
      label: revisionName(loaded.draft.revision_label) + ' · latest saved',
      value: { ...basis, revision: loaded.draft.revision },
    });
  }
  // Revision numbers restart for each source. History pages can repeat the latest save.
  const seen = new Set(
    options.map(({ value }) => JSON.stringify([value.source_revision, value.revision])),
  );
  let unconfirmed = false;
  for (const event of events) {
    if (event.action !== 'save') continue;
    const series = event.source_revision;
    if (series === undefined || !event.revision) {
      unconfirmed = true;
      continue;
    }
    const key = JSON.stringify([series, event.revision]);
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({
      label:
        revisionName(event.revision_label) +
        ' · ' +
        (event.source_revision || 'unspecified') +
        ' · ' +
        event.saved_at.slice(0, 10),
      value: { ...basis, source_revision: series, revision: event.revision },
    });
  }
  return { options, unconfirmed };
}

export function validBuildQuantity(value: number) {
  return value > 0 && value <= 1_000_000;
}
