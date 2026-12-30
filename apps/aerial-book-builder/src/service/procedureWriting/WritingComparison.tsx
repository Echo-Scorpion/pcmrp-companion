import { formatUi } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { useId, useMemo, useState } from 'react';
import { ModelAction } from '../procedureAi/ModelAction';
import { useModel } from '../procedureAi/useModel';
import { explainPhoto, polishBlock, polishWords, reasonSource } from '../procedureAi/wording';
import { FormattedText } from '../procedureFormatting/FormattedText';
import type { ProcedureWritingProps } from './index';
import {
  acceptWriting,
  writingAdvice,
  wordingLabel,
  currentChoice,
  type WritingChoice,
  type WritingReview,
  type WritingSelection,
} from './writing';

type Props = Omit<ProcedureWritingProps, 'active'> & {
  review: WritingReview;
  back: () => void;
};

function CompareStep({
  review,
  index,
  choice,
  change,
}: {
  review: WritingReview;
  index: number;
  choice: WritingChoice;
  change: (value: WritingChoice) => void;
}) {
  const t = useUiText();
  const name = useId();
  const { step, options, original, reason, englishRules } = review.rows[index];
  const advice = writingAdvice(step, review.draft.language, t);
  const number = review.at + index + 1;
  const editing = review.mode === 'step';
  const existingTitle = editing && review.draft.steps[review.at].title;
  const check = step.check;
  const originalText = !editing && original !== step.instruction ? step.instruction : '';
  const instructions = [{ label: 'Keep original wording', text: originalText }, ...options];
  return (
    <section className="pw-step lean-stack tight" aria-labelledby={name}>
      <h3 id={name}>
        {t('Step')} {number}
        {existingTitle && ' · ' + existingTitle}
        {step.critical && ' ' + t('· Critical')}
      </h3>
      <div className="pw-columns">
        <div className="lean-stack tight">
          <h4>{editing ? t('Current instruction') : t('Original note')}</h4>
          <p dir="auto">
            <FormattedText text={original} marks={editing ? step.instruction_marks : undefined} />
          </p>
          {editing && !!step.instruction_marks?.length && options.length > 0 && (
            <small>{t('Replacement wording clears emphasis in this instruction.')}</small>
          )}
          {editing && step.warning && (
            <p className="lean-caution" dir="auto">
              <b>{t('Warning')}</b> · {step.warning}
            </p>
          )}
          {editing && step.expected && (
            <p dir="auto">
              <b>{t('Expected')}</b> ·{' '}
              <FormattedText text={step.expected} marks={step.expected_marks} />
            </p>
          )}
          {check?.kind === 'measure' && (
            <p>
              <b>{t('Required measurement')}</b> ·{' '}
              {check.minimum && check.maximum && check.unit
                ? check.minimum + ' ' + t('to') + ' ' + check.maximum + ' ' + check.unit
                : t('Complete the measurement limits and unit in the draft.')}
            </p>
          )}
          {advice.length > 0 && (
            <aside className="pw-advice">
              <h4>{t('Things to check')}</h4>
              <ul>
                {advice.map((hint) => (
                  <li key={hint}>{hint}</li>
                ))}
              </ul>
            </aside>
          )}
        </div>
        <div className="lean-stack tight">
          {options.length ? (
            <fieldset className="pw-options">
              <legend>
                {t('Instruction for step')} {number}
              </legend>
              {instructions.map(({ label, text }, i) => (
                <label key={label} className="pw-choice">
                  <input
                    type="radio"
                    name={name}
                    value={i}
                    checked={choice.wording === i}
                    aria-label={wordingLabel(label, t)}
                    aria-describedby={text ? name + '-' + i : undefined}
                    onChange={() => change({ ...choice, wording: i })}
                  />
                  <span>
                    <b>{wordingLabel(label, t)}</b>
                    {text && (
                      <span dir="auto" id={name + '-' + i}>
                        {text}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </fieldset>
          ) : (
            <div className="lean-stack tight">
              <h4>
                {editing && englishRules
                  ? t('No wording change suggested')
                  : t('Keep original wording')}
              </h4>
              {originalText && <p dir="auto">{originalText}</p>}
            </div>
          )}
          {!existingTitle && step.title && (
            <label className="lean-check">
              <input
                type="checkbox"
                checked={choice.title}
                onChange={(event) => change({ ...choice, title: event.target.checked })}
              />
              <span>
                {t('Use title')} <bdi>{step.title}</bdi>
              </span>
            </label>
          )}
          {reason && (
            <label className="lean-check">
              <input
                type="checkbox"
                checked={!!choice.reason}
                onChange={(event) => change({ ...choice, reason: event.target.checked })}
              />
              <span>
                {t('Copy to Reasons why ·')} <bdi>{reason}</bdi>
              </span>
            </label>
          )}
          {!editing && step.warning && (
            <p className="lean-caution" dir="auto">
              {step.warning}
            </p>
          )}
          {!editing && step.expected && (
            <p dir="auto">
              <b>{t('Expected')}</b> · {step.expected}
            </p>
          )}
          {!editing &&
            step.fields?.map(({ label, text }) => (
              <p key={label} dir="auto">
                <b>{label}</b> · {text}
              </p>
            ))}
        </div>
      </div>
    </section>
  );
}

export function WritingComparison({ draft, files, review, disabled, back, apply }: Props) {
  const t = useUiText();
  const editing = review.mode === 'step';
  const [selections, setSelections] = useState<WritingSelection[]>(() =>
    review.rows.map(({ step }) => ({ title: !editing && !!step.title })),
  );
  const stale = draft !== review.draft;
  const original = review.rows[0];
  const language = review.draft.language;
  const inactive =
    !editing || disabled || stale ? 'Review the current step in an editable draft.' : '';
  const polish = useModel(
    { kind: 'polish', language },
    review,
    inactive || polishBlock(language, original.original, original.step),
    (model, signal) =>
      polishWords(model, signal, language, original.original, original.step.check?.unit),
  );
  const photo = useMemo(
    () => (editing ? reasonSource(review.draft, review.at, files ?? {}) : undefined),
    [editing, review, files],
  );
  const reason = useModel(
    { kind: 'reason', language },
    photo,
    inactive ||
      (original.reason
        ? 'This instruction already includes a reason to copy.'
        : (photo?.blocked ?? '')),
    (model, signal) => explainPhoto(model, signal, photo!),
  );
  const comparison = editing
    ? {
        ...review,
        rows: [
          {
            ...original,
            options: [...original.options, ...(polish.result ?? [])],
            reason: reason.result ?? original.reason,
          },
        ],
      }
    : review;
  const choices = comparison.rows.map((row, i) => currentChoice(row, selections[i]));
  const changed = !editing || choices[0].wording > 0 || choices[0].title || choices[0].reason;
  const count = review.rows.length;
  const action = editing
    ? t('Apply to step') + ' ' + (review.at + 1)
    : formatUi(count === 1 ? t('Add {count} step to draft') : t('Add {count} steps to draft'), {
        count,
      });
  return (
    <div className="pw-review">
      <div className="lean-body lean-stack">
        {stale && (
          <p role="alert" className="lean-problem">
            {t('The draft changed. Close this review and check the latest draft.')}
          </p>
        )}
        <p>
          {editing
            ? t('Compare the wording with the current instruction.')
            : review.mode === 'fill'
              ? formatUi(t('Start with empty step {step}.'), { step: review.at + 1 })
              : formatUi(t('Insert after step {step}.'), { step: review.at })}{' '}
          {t('Check every part number, limit and warning.')}
        </p>
        {!review.rows[0].englishRules && (
          <p className="lean-note">
            {t(
              'Wording and clarity checks are available for English only. You can still organize notes into steps.',
            )}
          </p>
        )}
        {editing && !stale && (
          <div className="pw-columns">
            {polish.result ? (
              <p role="status">
                {t(
                  'Three on-device suggestions are ready. Check every action and limit before choosing.',
                )}
              </p>
            ) : (
              <ModelAction
                action={polish.action}
                label={t('Polish with on-device AI')}
                detail={t('Review three alternatives alongside your instruction.')}
              />
            )}
            {reason.result ? (
              <p role="status">
                {t(
                  'Compare the proposed reason below with the photo and key points. Check that it is true.',
                )}
              </p>
            ) : (
              <ModelAction
                action={reason.action}
                label={t('Explain the photo')}
                detail={
                  t('Draft a reason from Key points and the local photo ·') +
                  ' ' +
                  (photo?.photo?.caption || t('Process photo'))
                }
              />
            )}
          </div>
        )}
        {comparison.rows.map((row, i) => (
          <CompareStep
            key={i}
            review={comparison}
            index={i}
            choice={choices[i]}
            change={(next) =>
              setSelections((old) =>
                old.map((choice, n) =>
                  i === n
                    ? {
                        title: next.title,
                        text: row.options[next.wording - 1]?.text,
                        explanation: next.reason ? row.reason : undefined,
                      }
                    : choice,
                ),
              )
            }
          />
        ))}
      </div>
      <footer className="pw-footer lean-line">
        <small>
          {t('Changes go to the draft only.')}{' '}
          {!!draft.translations?.length && t('Review each translation before saving.')}
        </small>
        <div className="lean-actions">
          <button type="button" onClick={back}>
            {editing ? t('Start from notes') : t('Back to notes')}
          </button>
          <button
            type="button"
            className="lean-primary"
            disabled={disabled || stale || !changed}
            onClick={() => {
              const { content, at } = acceptWriting(draft, comparison, choices);
              apply(content, at);
            }}
          >
            {action}
          </button>
        </div>
      </footer>
    </div>
  );
}
