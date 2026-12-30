import { parseCardScan } from '../kanbanCards';
import { feedbackLink } from '../procedureFeedback/code';
import { printedHistory, printedReference, scanDirectory } from '../procedureLibrary/catalog';
import { parseStation } from '../procedureWork';
import { trainingCode } from '../skillsTools';
import { parseTaskCode } from '../tasks/taskDisplay';

export type ScanTarget = 'procedures' | 'work' | 'tasks' | 'kanban' | 'training' | 'matrix';

export function matrixIdFromScan(raw: string): string | null {
  if (raw.length > 38 || /[^A-Za-z0-9._/-]/.test(raw)) return null;
  return /^MATRIX\/([A-Z0-9][A-Z0-9._-]{0,30})$/.exec(raw.toUpperCase())?.[1] ?? null;
}

export function stationCode(target: ScanTarget, raw: string): string | null {
  // Printed labels carry a prefix. Keep bare IDs, whitespace trimming and the
  // Enter suffix from a USB scanner exclusive to the existing text fields.
  if (raw.length > 70 || /[^A-Za-z0-9._/-]/.test(raw)) return null;
  const code = raw.toUpperCase();
  switch (target) {
    case 'kanban':
      return code.startsWith('KB/') && parseCardScan(raw) ? raw : null;
    case 'matrix':
      return matrixIdFromScan(raw) ? raw : null;
    case 'training':
      return code.startsWith('TR/') && trainingCode(raw) ? raw : null;
    case 'tasks':
      return code.startsWith('TASK/') && parseTaskCode(raw) ? raw : null;
    case 'procedures':
    case 'work':
      if (
        target === 'procedures' &&
        (scanDirectory(raw) || printedReference(raw) || printedHistory(raw) || feedbackLink(raw))
      )
        return raw;
      if (code.startsWith('SOP/') && parseStation(raw)) return raw;
      return code.startsWith('TASK/') && parseTaskCode(raw) ? raw : null;
  }
}
