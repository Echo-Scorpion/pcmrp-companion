import type { ProcedureContent } from '../service/generated/types.gen';
import { leanCode } from '../service/leanValues';
import type { SopFiles } from '../service/procedureMediaStudio/attachments';

export type Work = { content: ProcedureContent; files: SopFiles };

export function removeDraftStep(content: ProcedureContent, index: number): ProcedureContent {
  if (
    content.steps.length <= 1 ||
    !content.steps[index] ||
    content.steps.slice(index).some((step) => step.link || step.document_source)
  )
    return content;
  return {
    ...content,
    steps: content.steps.filter((_, i) => i !== index),
    translations: content.translations?.map((translation) => ({
      ...translation,
      steps: translation.steps.filter((_, i) => i !== index),
    })),
  };
}

export function keepReferenced(content: ProcedureContent, files: SopFiles): Work {
  const media = content.steps.flatMap((step) => step.media ?? []);
  const hashes = new Set(media.map((item) => item.sha256));
  const selected = content.thumbnail_sha256;
  if (
    selected &&
    !media.some((item) => item.sha256 === selected && !item.duration_ms && item.role !== 'bad')
  )
    content = { ...content, thumbnail_sha256: undefined };
  return {
    content,
    files: Object.fromEntries(Object.entries(files).filter(([key]) => hashes.has(key))),
  };
}

export function normalized(draft: ProcedureContent, tags: string): ProcedureContent {
  return {
    ...draft,
    procedure_id: leanCode(draft.procedure_id),
    title: draft.title.trim(),
    station: draft.station.trim(),
    folder: draft.folder?.trim() || null,
    tags: tags
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
    revision_note: draft.revision_note.trim(),
    steps: draft.steps.map((step) => ({
      ...step,
      title: step.title.trim(),
      instruction: step.instruction.trim(),
      expected: step.expected.trim(),
      warning: step.warning?.trim() || null,
      media: step.media?.map((item) => ({ ...item, alt: item.alt.trim() })),
    })),
  };
}
