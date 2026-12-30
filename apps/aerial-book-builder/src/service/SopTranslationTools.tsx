import { useUiText } from './interfaceLanguage';
import { useState } from 'react';
import type { ProcedureContent, ProcedureTranslation } from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import { useLeanTask } from './leanHooks';
import { LeanProblem } from './LeanShared';
import ExcelExport from './ExcelExport';
import { leanId } from './leanValues';
import { languageCode, languageName } from './procedureWork';
import { openTranslation, translationBook } from './sopTranslation';
import { ReviewedTranslations } from './procedureLanguage/ReviewedTranslations';
import { FieldCheck, TranslationFields } from './procedureLanguage/TranslationFields';
import { translationFields } from './procedureLanguage/translationReview';
import './procedureLanguage/language.css';

type TranslationProps = {
  draft: ProcedureContent;
  local: ProcedureTranslation;
  apply: (translation: ProcedureTranslation) => void;
};

export function SopTranslationTools({
  owner,
  original,
  draft,
  local,
  apply,
  setReading,
}: TranslationProps & {
  owner: LeanOwner;
  original?: ProcedureContent;
  setReading: (reading: boolean) => void;
}) {
  const t = useUiText();
  const fields = translationFields(draft, local, original);
  const validPair =
    languageCode.test(draft.language) &&
    languageCode.test(local.language) &&
    draft.language !== local.language &&
    (draft.translations ?? []).filter((t) => t.language === local.language).length <= 1;
  return (
    <>
      <p>
        {t(
          'Changing the language keeps your text. Check each translation against the source. All languages share the same images and checks. Each revision needs approval.',
        )}
      </p>
      {validPair && (
        <ReviewedTranslations
          owner={owner}
          key={draft.language + '/' + local.language}
          draft={draft}
          local={local}
          apply={apply}
          setReading={setReading}
        />
      )}
      <TranslationWorkbook draft={draft} local={local} apply={apply} validPair={validPair} />
      <TranslationFields draft={draft} local={local} fields={fields} apply={apply} />
    </>
  );
}

function TranslationWorkbook({
  draft,
  local,
  apply,
  validPair,
}: TranslationProps & { validPair: boolean }) {
  const t = useUiText();
  const task = useLeanTask();
  const [preview, review] = useState<{
    source: ProcedureContent;
    translation: ProcedureTranslation;
    file: string;
  }>();
  const ready = leanId.test(draft.procedure_id) && validPair;
  return (
    <details className="sop-workbook">
      <summary>{t('Translate in Excel')}</summary>
      <div className="lean-stack tight">
        <p>
          {t(
            'Save a workbook and fill in the Translation column on the Translate sheet. Keep the row order and the Reference sheet. Bring back the completed file to review it here.',
          )}
        </p>
        {!ready && (
          <small>
            {t('Enter a procedure ID and choose a different language for each translation.')}
          </small>
        )}
        <div className="lean-actions">
          <ExcelExport
            disabled={!ready || task.busy}
            source={draft}
            title={t('Export this language and source text')}
            workbook={() => translationBook(draft, local)}
          />
          <label>
            {t('Read completed workbook')}
            <input
              type="file"
              accept=".xlsx"
              disabled={!ready || task.busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                review(undefined);
                if (file)
                  void task.run(
                    () => openTranslation(file, draft, local),
                    (translation) => review({ source: draft, translation, file: file.name }),
                  );
              }}
            />
          </label>
        </div>
        {task.busy && <span role="status">{t('Checking translations…')}</span>}
        <LeanProblem message={task.error} />
        {preview &&
          (preview.source !== draft ? (
            <p className="lean-caution">
              {t('The draft changed. Read the file again before applying it.')}
            </p>
          ) : (
            <div className="lean-panel lean-stack">
              <b>
                {preview.file} · {languageName(local.language)} · {preview.translation.title}
              </b>
              <div className="sop-language-list">
                {translationFields(draft, preview.translation)
                  .filter((row) => row.required || row.value)
                  .map((row) => (
                    <div key={row.index} className="sop-language-preview">
                      <span>
                        <strong>
                          {row.step} · {row.field}
                        </strong>
                        <bdi lang={draft.language}>{row.original}</bdi>
                      </span>
                      <div>
                        <bdi lang={local.language}>{row.value}</bdi>
                        <FieldCheck row={row} />
                      </div>
                    </div>
                  ))}
              </div>
              <small>
                {t(
                  'This replaces the text for this language only. Read every step below before saving.',
                )}
              </small>
              <div className="lean-actions">
                <button
                  type="button"
                  className="lean-primary"
                  onClick={() => {
                    apply(preview.translation);
                    review(undefined);
                  }}
                >
                  {t('Apply translation')}
                </button>
                <button type="button" onClick={() => review(undefined)}>
                  {t('Keep current text')}
                </button>
              </div>
            </div>
          ))}
      </div>
    </details>
  );
}
