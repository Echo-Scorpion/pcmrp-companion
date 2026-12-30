import type { UiText } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import { fieldName } from '../procedureLanguage/fieldLabels';
import type { ProcedureContent, ProcedureResponse } from '../generated/types.gen';
import { leanCode, leanId, leanLabel } from '../leanValues';
import { savedSourceStatus, sourceWarning } from '../instructionSourceTools';
import { changedRevision } from '../sopCoverWork';
import { checkRequirement } from '../sopAuthor';
import { stepOrigins } from '../procedureComparison/alignment';
import { languageName, measurementProblem } from '../procedureWork';
import { draftLanguages } from '../procedureLanguage/languageChoice';
import { isBlank, needsCheck, translationFields } from '../procedureLanguage/translationReview';

export type DraftTarget = { step?: number; language?: number; field: string };
export type DraftFinding = {
  kind: 'complete' | 'review';
  location: string;
  message: string;
  target: DraftTarget;
};

function languageFindings(
  draft: ProcedureContent,
  previous: ProcedureContent | undefined,
  t: UiText,
  origins?: ReadonlyMap<number, number>,
) {
  const findings: DraftFinding[] = [];
  const translations = draft.translations ?? [];
  const languages = draftLanguages(
    draft.language,
    translations.map((t) => t.language),
    t,
  );
  for (const [index, language] of languages.entries()) {
    if (language.problem)
      findings.push({
        kind: 'complete',
        location: index === 0 ? t('Source language') : t('Translation') + ' ' + index,
        message: language.problem,
        target: { language: index - 1, field: 'language' },
      });
  }
  for (const [language, local] of translations.entries()) {
    const name = languages[language + 1].problem
      ? t('Translation') + ' ' + (language + 1)
      : languageName(local.language);
    for (const row of translationFields(draft, local, previous, origins)) {
      const blank = isBlank(row);
      if (!blank && !needsCheck(row)) continue;
      const reason = blank
        ? t('Translate this field.')
        : row.difference
          ? t('Compare numbers or units and exact wording with the source.')
          : row.emphasisChanged
            ? t('The source emphasis changed. Check the translation.')
            : t('The source changed. Check the translation.');
      findings.push({
        kind: blank ? 'complete' : 'review',
        location: name + ' · ' + fieldName(row.step, t),
        message: fieldName(row.field, t) + ' · ' + reason,
        target: { language, field: 'translation-' + row.index },
      });
    }
  }
  return findings;
}

type Earlier = Pick<
  ProcedureResponse,
  'content' | 'source_status' | 'source_review_required' | 'links_changed'
>;

export function checkDraft(draft: ProcedureContent, previous?: Earlier, t: UiText = (key) => key) {
  const findings: DraftFinding[] = [];
  const origins = previous && stepOrigins(previous.content.steps, draft.steps);
  function missing(field: string, message: string) {
    findings.push({ kind: 'complete', location: t('Procedure'), message, target: { field } });
  }
  if (!leanId.test(leanCode(draft.procedure_id))) missing('id', t('Enter a valid procedure ID.'));
  if (!leanLabel(draft.title)) missing('title', t('Give the procedure a title.'));
  if (!leanLabel(draft.station))
    missing('station', t('Enter the station where this work is done.'));
  for (const [index, step] of draft.steps.entries()) {
    const location = t('Step') + ' ' + (index + 1) + (step.title ? ' · ' + step.title : '');
    function add(kind: DraftFinding['kind'], field: string, message: string) {
      findings.push({ kind, location, message, target: { step: index, field } });
    }
    if (!leanLabel(step.title)) add('complete', 'step-title', t('Give this step a title.'));
    if (!step.instruction.trim())
      add('complete', 'instruction', t('Describe what the operator should do.'));
    if (!step.expected.trim()) add('complete', 'expected', t('Describe the expected result.'));
    const names = new Set<string>();
    for (const [n, detail] of (step.fields ?? []).entries()) {
      const key = detail.label.trim().toLowerCase();
      if (!leanLabel(detail.label) || names.has(key))
        add(
          'complete',
          'heading-' + n,
          formatUi(t('Give detail {detail} a distinct heading or remove it.'), { detail: n + 1 }),
        );
      else if (!detail.text.trim())
        add(
          'complete',
          'detail-' + n,
          formatUi(t('Fill in “{label}” or remove this detail.'), { label: detail.label }),
        );
      names.add(key);
    }
    const check = checkRequirement(step) ?? measurementProblem(step.check);
    if (check) add('complete', check.field, t(check.message));
    const old = origins?.get(index);
    const earlier = old === undefined ? undefined : previous?.content.steps[old];
    if (step.warning && !step.warning.trim())
      add('complete', 'warning', t('Enter the warning or clear the spaces from this field.'));
    else if (!step.warning && earlier?.title === step.title && earlier.warning)
      add(
        'review',
        'warning',
        t('The earlier warning was removed. Check whether it still applies.'),
      );
    else if (step.critical && !step.warning)
      add(
        'review',
        'warning',
        t('This step is critical. Check whether the operator needs a warning.'),
      );
    if (
      changedRevision(step.link, previous?.links_changed) &&
      previous?.content.steps.some(
        ({ link }) =>
          link &&
          link.procedure_id === step.link?.procedure_id &&
          link.revision === step.link.revision,
      )
    )
      add(
        'complete',
        'link',
        t('The linked procedure changed. Check the latest approved revision.'),
      );
    const status = savedSourceStatus(previous, step.document_source);
    if (status && status.state !== 'current')
      add(
        'review',
        'document',
        sourceWarning(status, t) + ' ' + t('Review the saved page before approval.'),
      );
  }
  findings.push(...languageFindings(draft, previous?.content, t, origins));
  if (!draft.revision_note.trim()) missing('note', t('Explain what changed in this revision.'));
  return findings;
}
