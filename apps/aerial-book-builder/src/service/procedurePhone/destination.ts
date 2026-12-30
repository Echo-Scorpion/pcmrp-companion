import type { ProcedureContent, SopCaptureRow, SopCaptureScope } from '../generated/types.gen';
import { UiFailure } from '../interfaceLanguage/issue';
import { leanCode, leanId, leanLabel } from '../leanValues';
import { appendDictation } from '../procedureMediaStudio/localSpeech';
import { checkRows } from '../procedureMediaStudio/captureBounds';
import { appendMediaSteps, room } from '../procedureMediaStudio/sequence';
import { languageCode, newStep } from '../procedureWork';
import { editSourceStep } from '../sopAuthor';
import { digest, stageInstruction, type SopFiles } from '../sopFiles';

export type Source = {
  binding: string;
  revision: string;
  status: SopCaptureScope['expected_status'];
};
const changed = 'The phone destination changed. Close this code and start again.';
const incomplete = 'The transfer is incomplete. Check your phone and try again.';

export async function destination(
  draft: ProcedureContent,
  source: Source,
  at: number | null,
  edit = false,
): Promise<SopCaptureScope> {
  const id = leanCode(draft.procedure_id);
  if (!leanId.test(id)) throw new UiFailure('Enter a procedure ID before making a phone code.');
  if (!languageCode.test(draft.language) || (draft.folder && !leanLabel(draft.folder)))
    throw new UiFailure('Check the folder and source language first.');
  if (draft.translations?.some((t) => t.steps.length !== draft.steps.length))
    throw new UiFailure('Align the translations with the existing steps first.');
  if (edit) {
    if (at !== null || !source.status || !/^[1-9][0-9]{0,18}$/.test(source.revision))
      throw new UiFailure(changed);
    return {
      procedure_id: id,
      expected_revision: source.revision,
      expected_status: source.status,
      folder: draft.folder?.trim() || null,
      language: draft.language,
      draft_sha256: await digest(new Blob([JSON.stringify([id, source, 'edit'])])),
      edit_revision: true,
      step: null,
      spaces: 1,
      max_bytes: 0,
      word_space: 0,
    };
  }
  const target = at === null ? null : draft.steps[at];
  if (at !== null && (!target || at >= 40)) throw new UiFailure(changed);
  const { bytes } = await stageInstruction(draft, {});
  const spaces = target
    ? 6 - Number(!!target.photo) - (target.media?.length ?? 0)
    : room(draft).available;
  const word_space = target
    ? Math.max(
        0,
        1200 -
          target.instruction.length -
          Number(!!target.instruction && !/\s$/u.test(target.instruction)),
      )
    : 1200;
  const max_bytes = 24 * 1024 * 1024 - bytes;
  if (spaces < 0 || (!target && !spaces) || (!word_space && (!spaces || !max_bytes)))
    throw new UiFailure('Choose a step with space for text or files.');
  // No titles, instructions, media or reviewer names go to the phone. Detect even draft-only changes here.
  const draft_sha256 = await digest(new Blob([JSON.stringify([draft, source, at])]));
  return {
    procedure_id: id,
    expected_revision: source.revision,
    expected_status: source.status,
    folder: draft.folder?.trim() || null,
    language: draft.language,
    draft_sha256,
    step: at === null ? null : at + 1,
    spaces,
    max_bytes,
    word_space,
  };
}

export async function planImport(
  draft: ProcedureContent,
  source: Source,
  scope: SopCaptureScope,
  rows: SopCaptureRow[],
  files: SopFiles,
) {
  if (scope.edit_revision) throw new UiFailure(changed);
  const at = scope.step === null ? null : scope.step - 1;
  const bound = await destination(draft, source, at);
  if ((Object.keys(bound) as (keyof SopCaptureScope)[]).some((key) => scope[key] !== bound[key]))
    throw new UiFailure(changed);
  if (checkRows(scope, rows)) throw new UiFailure(incomplete);
  const items = rows
    .flatMap((row) => row.media ?? [])
    .map((media) => {
      const file = files[media.sha256];
      if (!file || file.type !== media.mime || file.size !== media.size)
        throw new UiFailure(incomplete);
      return { file, media };
    });
  if (at === null) {
    const steps = rows.map((row) => ({
      ...newStep(),
      title: row.title!.trim(),
      instruction: row.words?.trim() ?? '',
      media: row.media ?? [],
    }));
    return appendMediaSteps(draft, steps, room(draft).at, items);
  }
  const step = draft.steps[at],
    row = rows[0];
  const content = editSourceStep(draft, at, {
    ...(row.words && {
      instruction: appendDictation(step.instruction, row.words),
      instruction_marks: step.instruction_marks,
    }),
    ...(items.length && { media: [...(step.media ?? []), ...items.map((item) => item.media)] }),
  });
  const { bytes } = await stageInstruction(content, files);
  return { content, at, items, bytes };
}
export type Plan = Awaited<ReturnType<typeof planImport>>;
