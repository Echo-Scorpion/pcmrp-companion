import type { ProcedureStep, SopCaptureRow, SopCaptureScope } from '../generated/types.gen';
import { UiFailure } from '../interfaceLanguage/issue';
import type { LocalModel } from '../procedureAi/model';
import { polishBlock, polishWords } from '../procedureAi/wording';
import { checkRows } from '../procedureMediaStudio/captureBounds';

export type Wording = {
  original: SopCaptureRow;
  options: Awaited<ReturnType<typeof polishWords>>;
  choice: number;
};
type Edits = Partial<Record<number, Wording>>;
const changed = () => new UiFailure('This transfer changed. Check the phone again.');

export function eligible(scope: SopCaptureScope, row: SopCaptureRow, target?: ProcedureStep) {
  if (scope.edit_revision || !row.words || !!scope.step !== !!target) return false;
  if (target?.instruction && polishBlock(scope.language, target.instruction, target)) return false;
  return !polishBlock(scope.language, row.words, target);
}

// Local suggestions never become a new source of authority. Only a reviewed
// instruction may differ from the exact received rows, never titles or media.
export function reviewedRows(scope: SopCaptureScope, rows: SopCaptureRow[], edits?: Edits) {
  if (scope.edit_revision || checkRows(scope, rows)) throw changed();
  if (!edits) return rows;
  const next = rows.slice();
  for (const [key, edit] of Object.entries(edits)) {
    const i = Number(key);
    if (!edit || !rows[i] || edit.original !== rows[i] || !Number.isInteger(edit.choice))
      throw changed();
    if (!edit.choice) continue;
    const picked = edit.options[edit.choice - 1];
    if (!picked) throw changed();
    next[i] = { ...rows[i], words: picked.text };
  }
  if (checkRows(scope, next)) throw changed();
  return next;
}

export async function phoneAlternatives(
  model: LocalModel,
  signal: AbortSignal,
  scope: SopCaptureScope,
  rows: SopCaptureRow[],
  index: number,
  target?: ProcedureStep,
): Promise<Wording> {
  signal.throwIfAborted();
  const original = rows[index];
  if (!original?.words || checkRows(scope, rows) || !eligible(scope, original, target))
    throw changed();
  // Keep the original title, existing instruction, photographs and actor data out of the request.
  const options = await polishWords(model, signal, scope.language, original.words);
  signal.throwIfAborted();
  for (let choice = 1; choice <= options.length; choice++) {
    reviewedRows(scope, rows, { [index]: { original, options, choice } });
  }
  return { original, options, choice: 0 };
}
