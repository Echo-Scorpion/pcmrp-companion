import type { ProcedureResponse, SopLink } from '../generated/types.gen';
import { readPixels } from '../stationScan/reader';
import { UiFailure } from '../interfaceLanguage/issue';
import { feedbackCode } from './code';
import { acceptsFeedback } from './policy';

export async function verifyFeedbackCode(
  source: SopLink,
  grid: ProcedureResponse['feedback_grid'],
) {
  // Older services supply only the station code. Never invent a revision label for them.
  if (grid == null) return;
  return verifyPrintedCode(
    feedbackCode(source),
    grid,
    new UiFailure('The feedback code does not match this sheet. Refresh the preview.'),
  );
}

export async function verifyPrintedCode(
  expected: string,
  grid: readonly string[] | null | undefined,
  message: string | UiFailure = new UiFailure(
    'The printed code does not match this item. Refresh the preview.',
  ),
): Promise<void> {
  const problem = message instanceof UiFailure ? message : new Error(message);
  if (
    !Array.isArray(grid) ||
    grid.length < 21 ||
    grid.length > 85 ||
    grid.some(
      (line) => typeof line !== 'string' || line.length !== grid.length || /[^01]/.test(line),
    )
  )
    throw problem;
  // Match LeanQr's four-module white border and use the same offline reader as a scan.
  const scale = 4;
  const width = (grid.length + 8) * scale;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 0; y < grid.length; y++)
    for (let x = 0; x < grid.length; x++) {
      if (grid[y][x] !== '1') continue;
      for (let dy = 0; dy < scale; dy++)
        for (let dx = 0; dx < scale; dx++) {
          const at = 4 * (((y + 4) * scale + dy) * width + (x + 4) * scale + dx);
          data.fill(0, at, at + 3);
        }
    }
  if (!expected || (await readPixels({ data, width, height: width })) !== expected) throw problem;
}

export function verifySameCodes(preview: ProcedureResponse, fresh: ProcedureResponse) {
  if (
    fresh.selected.procedure_id !== preview.selected.procedure_id ||
    fresh.current?.procedure_id !== preview.current?.procedure_id ||
    acceptsFeedback(fresh) !== acceptsFeedback(preview) ||
    JSON.stringify(fresh.grid) !== JSON.stringify(preview.grid) ||
    JSON.stringify(fresh.history_grid) !== JSON.stringify(preview.history_grid) ||
    JSON.stringify(fresh.feedback_grid) !== JSON.stringify(preview.feedback_grid)
  )
    throw new UiFailure(
      'The printed codes changed. Refresh the preview and check this revision again.',
    );
}
