import { fieldName, fieldPrompt } from './fieldLabels';
import { useUiText } from '../interfaceLanguage';
import { useId, useRef, type ChangeEvent, type KeyboardEvent } from 'react';
import type { ProcedureContent, ProcedureTranslation } from '../generated/types.gen';
import { FormattedField } from '../procedureFormatting/FormattedField';
import { FormattedText } from '../procedureFormatting/FormattedText';
import { DictateInstruction } from '../procedureMediaStudio/DictateInstruction';
import { languageCode, languageName } from '../procedureWork';
import { editField, isBlank, needsCheck, nextField, type Field } from './translationReview';

export function FieldCheck({ row }: { row: Field }) {
  const t = useUiText();
  return (
    <>
      {row.emphasisChanged && (
        <p className="lean-alert">{t('The source emphasis changed. Check this translation.')}</p>
      )}
      {row.previous !== undefined && (
        <p className="lean-alert">
          {t('The source changed. Check this translation.')}
          {row.previous && (
            <>
              {' '}
              {t('Earlier text ·')} <bdi>{row.previous}</bdi>
            </>
          )}
        </p>
      )}
      {row.difference && (
        <p className="lean-alert">
          {t('Check the numbers, units or codes. Source ·')}{' '}
          <bdi>{row.difference.before.join(' · ') || t('none')}</bdi> {t('/ Translation ·')}{' '}
          <bdi>{row.difference.after.join(' · ') || t('none')}</bdi>
        </p>
      )}
    </>
  );
}

type Control = HTMLInputElement | HTMLTextAreaElement;

export function TranslationFields({
  draft,
  local,
  fields,
  apply,
}: {
  draft: ProcedureContent;
  local: ProcedureTranslation;
  fields: Field[];
  apply: (translation: ProcedureTranslation) => void;
}) {
  const t = useUiText();
  const id = useId();
  const last = useRef(-1);
  const remaining = fields.filter(isBlank).length;
  const checks = fields.filter(needsCheck).length;
  const required = fields.filter((row) => row.required).length;
  const source = languageCode.test(draft.language) ? draft.language : undefined;
  const target = languageCode.test(local.language) ? local.language : undefined;

  function jump(kind: 'blank' | 'check') {
    const next = nextField(fields, last.current, kind);
    if (next >= 0) document.getElementById(id + next)?.focus();
  }

  function navigate(event: KeyboardEvent<Control>, row: Field) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    if (event.ctrlKey) {
      event.preventDefault();
      jump(event.shiftKey ? 'check' : 'blank');
    } else if (event.currentTarget instanceof HTMLInputElement) {
      event.preventDefault();
      document.getElementById(id + (row.index + 1))?.focus();
    }
  }

  return (
    <div className="lean-stack sop-language-fields">
      <div className="lean-stack tight">
        <div className="lean-line">
          <h3>
            {source ? languageName(source) : t('Source')} {t('to')}{' '}
            {target ? languageName(target) : t('translation')}
          </h3>
          <div className="lean-actions">
            <span role="status">
              {required - remaining} {t('of')} {required} {t('fields filled')}
            </span>
            <button type="button" disabled={!remaining} onClick={() => jump('blank')}>
              {t('Next blank')}
            </button>
            {!!checks && (
              <button type="button" onClick={() => jump('check')}>
                {t('Check wording (')}
                {checks})
              </button>
            )}
          </div>
        </div>
        <small>
          {t(
            'Ctrl + Enter moves to the next blank. Ctrl + Shift + Enter jumps to a field to check.',
          )}
        </small>
      </div>
      {fields.map((row) => {
        const key = id + row.index;
        const input = {
          id: key,
          'data-draft-field': 'translation-' + row.index,
          dir: 'auto',
          lang: target,
          required: row.required,
          maxLength: row.limit,
          value: row.value,
          'aria-describedby': key + '-source' + (needsCheck(row) ? ' ' + key + '-check' : ''),
          onFocus: () => {
            last.current = row.index;
          },
          onChange: (event: ChangeEvent<Control>) =>
            apply(editField(draft, local, row.index, event.target.value)),
          onKeyDown: (event: KeyboardEvent<Control>) => navigate(event, row),
        };
        return (
          <div key={key} className="sop-translation" data-start={row.field === 'Title'}>
            <div className="lean-stack tight" id={key + '-source'}>
              {row.field === 'Title' ? (
                <h4>
                  {fieldName(row.step, t)} · {fieldName(row.field, t)}
                </h4>
              ) : (
                <strong>{fieldName(row.field, t)}</strong>
              )}
              {row.original ? (
                <p
                  dir="auto"
                  lang={source}
                  className={row.field === 'Warning' ? 'lean-alert' : undefined}
                >
                  <FormattedText text={row.original} marks={row.formatting?.source} />
                </p>
              ) : (
                <small>
                  {row.required
                    ? t('Finish this field in the source first.')
                    : t('No source warning.')}
                </small>
              )}
            </div>
            <div className="lean-stack tight">
              {row.formatting ? (
                <FormattedField
                  {...input}
                  label={fieldPrompt(row, t)}
                  marks={row.formatting.marks}
                  rows={row.field === 'Instruction' ? 3 : 2}
                  change={(text, marks) => apply(editField(draft, local, row.index, text, marks))}
                />
              ) : (
                <label>
                  {fieldPrompt(row, t)}
                  {row.limit === 96 ? (
                    <input {...input} />
                  ) : (
                    <textarea {...input} rows={row.field === 'Instruction' ? 3 : 2} />
                  )}
                </label>
              )}
              {row.field === 'Instruction' && target && (
                <DictateInstruction
                  key={target}
                  step={String(row.step)}
                  language={target}
                  value={row.value}
                  change={(text) =>
                    apply(editField(draft, local, row.index, text, row.formatting?.marks))
                  }
                />
              )}
              {needsCheck(row) && (
                <div id={key + '-check'}>
                  <FieldCheck row={row} />
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
