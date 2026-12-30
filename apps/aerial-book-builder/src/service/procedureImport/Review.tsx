import { issueText } from '../interfaceLanguage/issue';
import { useUiText, type UiText } from '../interfaceLanguage';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ProcedureContent } from '../generated/types.gen';
import { mapDraft, type Placement } from './mapping';
import type { Source } from './source';

type Props = {
  source: Source;
  draft: ProcedureContent;
  placement: Placement;
  apply: (plan: ReturnType<typeof mapDraft>) => void;
  back: (at?: number) => void;
};

function planFor(draft: ProcedureContent, source: Source, placement: Placement, t: UiText) {
  try {
    return mapDraft(draft, source, placement, t);
  } catch (reason) {
    return reason instanceof Error ? issueText(reason, t) : t('Review the selected steps again.');
  }
}

export function Review({ draft, source, placement, apply, back }: Props) {
  const t = useUiText();
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
    heading.current?.scrollIntoView({ block: 'start' });
  }, []);
  const plan = planFor(draft, source, placement, t);
  if (typeof plan === 'string')
    return (
      <section className="pi-body lean-stack">
        <p role="alert" className="lean-problem">
          {plan}
        </p>
        <button type="button" onClick={() => back()}>
          {t('Back to mapping')}
        </button>
      </section>
    );
  const { content, at, remaining } = plan;
  const steps = content.steps.slice(at);
  const selected = source.rows.map((r, i) => (r.selected ? i : -1)).filter((i) => i >= 0);
  const destination =
    [draft.procedure_id, draft.title].filter(Boolean).join(' · ') || t('Untitled procedure');
  const unfinished = steps.filter(
    (step) =>
      !step.expected.trim() || !step.instruction.trim() || (step.photo && !step.photo.alt.trim()),
  ).length;
  return (
    <section className="pi-body lean-stack">
      <div className="lean-line">
        <h3 tabIndex={-1} ref={heading}>
          {t('Add to')} {destination}
        </h3>
        <button type="button" onClick={() => back()}>
          {t('Back to mapping')}
        </button>
      </div>
      <p>
        {t('From')} <bdi>{source.name}</bdi> · {steps.length} {t('selected ·')} {remaining.length}{' '}
        {t('left in this file after adding')}
      </p>
      {at > 0 ? (
        <p className="lean-caution">
          {(at === 1
            ? t(
                'This keeps {count} existing step and adds to the same procedure. For a different procedure, close this window and open the queue from a new draft.',
              )
            : t(
                'This keeps {count} existing steps and adds to the same procedure. For a different procedure, close this window and open the queue from a new draft.',
              )
          ).replace('{count}', String(at))}
        </p>
      ) : (
        <p>{t('The first selected step fills the empty step in this draft.')}</p>
      )}
      {unfinished > 0 && (
        <p className="lean-caution">
          {unfinished} {unfinished === 1 ? t('step needs') : t('steps need')}{' '}
          {t(
            'an instruction, expected result or photo description before you can save. Complete missing details in the editor.',
          )}
        </p>
      )}
      {!!draft.translations?.length && (
        <p className="lean-note">
          {t('Complete the new steps in')}{' '}
          {draft.translations.length === 1
            ? t('the translation')
            : t('all {count} translations').replace(
                '{count}',
                String(draft.translations.length),
              )}{' '}
          {t('before saving. Existing translations stay with their steps.')}
        </p>
      )}
      <ol className="pi-review" start={at + 1}>
        {steps.map((step, index) => (
          <li key={index}>
            <div className="lean-line">
              <h4>
                {at + index + 1} · {step.title}
              </h4>
              <button type="button" onClick={() => back(selected[index])}>
                {t('Edit step')} {at + index + 1}
              </button>
            </div>
            {step.warning && (
              <p className="lean-caution" dir="auto">
                {step.warning}
              </p>
            )}
            <p dir="auto">{step.instruction || t('Instruction needed')}</p>
            <p dir="auto">
              <strong>{t('Expected result')}</strong> ·{' '}
              {step.expected || t('Complete before saving')}
            </p>
            {step.photo && (
              <div className="lean-actions">
                <img
                  loading="lazy"
                  src={'data:' + step.photo.mime + ';base64,' + step.photo.data}
                  alt={step.photo.alt || t('Imported page')}
                />
                {step.photo.alt || t('Photo description needed')}
              </div>
            )}
          </li>
        ))}
      </ol>
      <p>
        {t(
          'Adding steps updates this draft only. Check every warning, measurement and result before submitting for approval.',
        )}
      </p>
      {error && (
        <p role="alert" className="lean-problem">
          {error}
        </p>
      )}
      <footer className="lean-line pi-footer">
        <label className="lean-check">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
          />
          {t('I checked these steps against the original and they belong in this procedure.')}
        </label>
        <button
          type="button"
          className="lean-primary"
          disabled={!acknowledged}
          onClick={() => {
            if (!acknowledged) return;
            try {
              apply(plan);
            } catch {
              setError(t('The draft could not accept these steps. The queue is unchanged.'));
            }
          }}
        >
          {t('Add')} {steps.length} {steps.length === 1 ? t('step') : t('steps')} {t('to draft')}
        </button>
      </footer>
    </section>
  );
}
