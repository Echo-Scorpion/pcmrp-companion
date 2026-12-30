import type { ProcedureResponse } from './generated/types.gen';
import { instructionLabels } from './instructionLabels';

export function utcDay(value: string) {
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : undefined;
}

export function approvalDate(selected: ProcedureResponse['selected']) {
  return selected.status === 'approved' ? utcDay(selected.changed_at) : undefined;
}

export function revisionDates(detail: ProcedureResponse, language: string) {
  const labels = instructionLabels(language);
  const { selected, raised_on, saved_on } = detail;
  const approval = approvalDate(selected);
  return [
    raised_on && labels.raised + ' ' + raised_on,
    saved_on && labels.savedOn + ' ' + saved_on,
    approval && labels.approved + ' ' + approval,
    selected.review_on && labels.reviewBy + ' ' + selected.review_on,
    selected.signoffs > 0 && labels.signatures + ' ' + selected.approvals + '/' + selected.signoffs,
  ]
    .filter(Boolean)
    .join(' · ');
}
