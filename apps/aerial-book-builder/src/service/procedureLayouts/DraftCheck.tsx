import { useUiText } from '../interfaceLanguage';
import { ArrowRight, ListChecks } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ProcedureContent, ProcedureResponse } from '../generated/types.gen';
import { LeanPager } from '../LeanShared';
import { languageName } from '../procedureWork';
import { checkDraft, type DraftFinding, type DraftTarget } from './check';
import { DraftDialog } from './DraftDialog';

type Props = {
  draft: ProcedureContent;
  previous?: ProcedureResponse;
  disabled: boolean;
  edit: (target: DraftTarget) => void;
};

export function DraftCheck({ draft, previous, disabled, edit }: Props) {
  const t = useUiText();
  const [open, show] = useState(false);
  const findings = useMemo(
    () => (open ? checkDraft(draft, previous, t) : []),
    [open, draft, previous, t],
  );
  return (
    <>
      <button type="button" aria-haspopup="dialog" disabled={disabled} onClick={() => show(true)}>
        <ListChecks size={16} aria-hidden />
        {t('Check draft')}
      </button>
      {open && (
        <DraftDialog title={t('Draft check')} close={() => show(false)}>
          <div className="sop-draft-body lean-stack">
            {findings.length > 0 && <p>{t('Select an item to edit it in the draft.')}</p>}
            {findings.length === 0 ? (
              <strong>{t('No items found in these checks.')}</strong>
            ) : (
              <Findings
                draft={draft}
                findings={findings}
                edit={(target) => {
                  show(false);
                  edit(target);
                }}
              />
            )}
            <small>
              {previous &&
                t('Links reflect the revisions available when you opened this instruction.')}
              {' ' +
                t('Save draft checks the full procedure. Supervisor review is still required.')}
            </small>
          </div>
        </DraftDialog>
      )}
    </>
  );
}

function Findings({
  draft,
  findings,
  edit,
}: Pick<Props, 'draft' | 'edit'> & { findings: DraftFinding[] }) {
  const t = useUiText();
  const [language, select] = useState('all');
  const [offset, setOffset] = useState(0);
  const size = 20;
  const languages = new Set(findings.map((item) => item.target.language ?? -1));
  const visible =
    language === 'all'
      ? findings
      : findings.filter((item) => (item.target.language ?? -1) === Number(language));
  return (
    <>
      {languages.size > 1 && (
        <label>
          {t('Show language')}
          <select
            value={language}
            onChange={(event) => {
              select(event.target.value);
              setOffset(0);
            }}
          >
            <option value="all">{t('All languages')}</option>
            {Array.from(languages).map((index) => (
              <option value={index} key={index}>
                {index < 0
                  ? t('Source')
                  : t('Translation') +
                    ' ' +
                    (index + 1) +
                    ' · ' +
                    languageName(draft.translations?.[index]?.language ?? '')}
              </option>
            ))}
          </select>
        </label>
      )}
      <LeanPager
        offset={offset}
        next={offset + size < visible.length ? offset + size : null}
        size={size}
        onPage={setOffset}
      />
      {(['complete', 'review'] as const).map((kind) => {
        const rows = visible.slice(offset, offset + size).filter((row) => row.kind === kind);
        if (!rows.length) return null;
        return (
          <section key={kind} className="lean-stack tight">
            <h3>
              {kind === 'complete' ? t('Complete before saving') : t('Review before approval')}
            </h3>
            <ul className="sop-draft-findings">
              {rows.map((row, index) => (
                <li key={index}>
                  <button type="button" onClick={() => edit(row.target)}>
                    <strong>{row.location}</strong>
                    <span>{row.message}</span>
                    <ArrowRight size={16} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}
