import { formatUi } from '../interfaceLanguage/issue';
import { fieldName } from './fieldLabels';
import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import type {
  ProcedureContent,
  ProcedureSummary,
  ProcedureTranslation,
} from '../generated/types.gen';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { LeanLoading, LeanPager, LeanProblem } from '../LeanShared';
import { languageName } from '../procedureWork';
import { OnDeviceTranslation } from '../procedureAi/TranslationReview';
import { FormattedText } from '../procedureFormatting/FormattedText';
import {
  applyTranslations,
  offersTranslation,
  reviewTranslations,
  type Suggestion,
} from './translationReview';

type Props = {
  owner: LeanOwner;
  draft: ProcedureContent;
  local: ProcedureTranslation;
  setReading: (reading: boolean) => void;
  apply: (translation: ProcedureTranslation) => void;
};

function ChooseReference({
  owner,
  source,
  target,
  choose,
}: {
  owner: LeanOwner;
  source: string;
  target: string;
  choose: (item: ProcedureSummary) => void;
}) {
  const t = useUiText();
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const list = useLeanData(owner, lean.procedures, {
    search: search.trim(),
    show: 'approved',
    kind: 'translated',
    offset,
  });
  const items = list.data?.items.filter((item) => offersTranslation(item, source, target));
  return (
    <>
      <label>
        {t('Find a translated procedure')}
        <input
          type="search"
          maxLength={96}
          value={search}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
          }}
          onChange={(e) => {
            setSearch(e.target.value);
            setOffset(0);
          }}
        />
      </label>
      {list.data && items ? (
        <>
          {items.length ? (
            <div className="sop-language-list">
              {items.map((item) => (
                <button
                  key={item.procedure_id}
                  className="lean-link"
                  type="button"
                  onClick={() => choose(item)}
                >
                  {item.procedure_id} · {item.title} {t('· Revision')} {item.revision}
                </button>
              ))}
            </div>
          ) : (
            <p role="status">
              {t('No approved')} {source} {t('to')} {target}{' '}
              {t('translation on this page. Try another search or enter text below.')}
            </p>
          )}
          <LeanPager offset={offset} next={list.data.next_offset} size={30} onPage={setOffset} />
        </>
      ) : (
        <LeanLoading {...list} />
      )}
    </>
  );
}

const skipReasons = {
  conflict: 'Different translations found.',
  values: 'Numbers, units or codes differ.',
  length: 'The translation is too long for this field.',
  duplicate: 'Two choices would have the same label.',
} as const;

function PreviewRow({
  row,
  reference,
  checked,
  toggle,
  source,
  target,
}: {
  row: Suggestion;
  reference: string;
  source: string;
  target: string;
  checked: boolean;
  toggle: () => void;
}) {
  const t = useUiText();
  return (
    <label className="sop-language-pair">
      <input type="checkbox" checked={checked} onChange={toggle} disabled={!row.proposed} />
      <span>
        <strong>
          {fieldName(row.step, t)} · {fieldName(row.field, t)}
        </strong>
        <small>{reference}</small>
        <bdi lang={source}>{row.original}</bdi>
      </span>
      {row.proposed ? (
        <bdi lang={target}>
          <FormattedText text={row.proposed} marks={row.marks} />
        </bdi>
      ) : (
        <span className="lean-alert">
          {row.reason && t(skipReasons[row.reason])} {t('Enter this one by hand.')}
        </span>
      )}
    </label>
  );
}

function ProposalList({
  rows,
  reference,
  selected,
  select,
  source,
  target,
}: {
  rows: Suggestion[];
  reference: string;
  selected: number[];
  select: (value: number[]) => void;
  source: string;
  target: string;
}) {
  const t = useUiText();
  const available = rows.filter((row) => row.proposed);
  return (
    <>
      {!!available.length && (
        <div className="lean-actions">
          <label className="lean-check">
            <input
              type="checkbox"
              ref={(box) => {
                if (box)
                  box.indeterminate = selected.length > 0 && selected.length < available.length;
              }}
              checked={selected.length === available.length}
              onChange={(e) => select(e.target.checked ? available.map((row) => row.index) : [])}
            />
            {t('Select all')} {available.length} {t('suggestions')}
          </label>
          <span role="status">
            {selected.length} {t('selected')}
          </span>
        </div>
      )}
      <div className="sop-language-list">
        {rows.map((row) => (
          <PreviewRow
            reference={reference}
            key={row.index}
            row={row}
            source={source}
            target={target}
            checked={selected.includes(row.index)}
            toggle={() =>
              select(
                selected.includes(row.index)
                  ? selected.filter((n) => n !== row.index)
                  : [...selected, row.index],
              )
            }
          />
        ))}
      </div>
    </>
  );
}

export function ReviewedTranslations({ owner, draft, local, setReading, apply }: Props) {
  const t = useUiText();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<{
    item: ProcedureSummary;
    rows: Suggestion[];
    source: ProcedureContent;
  }>();
  const [selected, setSelected] = useState<number[]>([]);
  const [notice, setNotice] = useState<{ count: number; id: string; revision: string }>();
  const task = useLeanTask();
  const available = preview?.rows.filter((row) => row.proposed) ?? [];
  const pair =
    languageName(draft.language) +
    ' (' +
    draft.language +
    ') to ' +
    languageName(local.language) +
    ' (' +
    local.language +
    ')';

  function choose(item: ProcedureSummary) {
    setNotice(undefined);
    setSelected([]);
    void task.run(
      async (signal) => {
        const approved = await lean.procedure(
          owner,
          { procedure_id: item.procedure_id, revision: item.revision },
          signal,
        );
        return reviewTranslations(draft, local, item, approved);
      },
      (rows) => setPreview({ item, rows, source: draft }),
    );
  }

  function accept() {
    if (!preview || !selected.length || preview.source !== draft || task.busy) return;
    const { item, rows } = preview;
    setReading(true);
    void task.run(
      async (signal) => {
        try {
          const fresh = await lean.procedure(
            owner,
            { procedure_id: item.procedure_id, revision: item.revision },
            signal,
          );
          return applyTranslations(
            draft,
            local,
            item,
            fresh,
            rows.filter((row) => selected.includes(row.index)),
          );
        } finally {
          setReading(false);
        }
      },
      (translation) => {
        apply(translation);
        setNotice({ count: selected.length, id: item.procedure_id, revision: item.revision });
        setPreview(undefined);
        setOpen(false);
      },
    );
  }

  function reset() {
    task.clearError();
    setPreview(undefined);
    setSelected([]);
  }

  return (
    <div className="lean-stack tight">
      {!open && <OnDeviceTranslation owner={owner} draft={draft} local={local} apply={apply} />}
      <div className="lean-actions">
        <button
          type="button"
          aria-expanded={open}
          disabled={task.busy}
          onClick={() => {
            reset();
            setOpen(!open);
            setNotice(undefined);
          }}
        >
          {open ? t('Close suggestions') : t('Reuse approved translations')}
        </button>
        {notice && (
          <p role="status">
            {formatUi(
              notice.count === 1
                ? t(
                    'Added {count} field from {id} · Revision {revision}. Review the draft before saving.',
                  )
                : t(
                    'Added {count} fields from {id} · Revision {revision}. Review the draft before saving.',
                  ),
              notice,
            )}
          </p>
        )}
      </div>
      {open && (
        <fieldset className="lean-stack tight" disabled={task.busy}>
          <p>
            {t('Translation memory · Choose an approved procedure in')} {pair}
            {t(
              '. Only exact matches for blank fields appear. This reuses reviewed text without running a model.',
            )}
          </p>
          {!preview ? (
            <ChooseReference
              owner={owner}
              source={draft.language}
              target={local.language}
              choose={choose}
            />
          ) : (
            <>
              <div className="lean-line">
                <h4>
                  {preview.item.procedure_id} · {preview.item.title} {t('· Revision')}{' '}
                  {preview.item.revision}
                </h4>
                <button type="button" onClick={reset}>
                  {t('Choose another procedure')}
                </button>
              </div>
              {preview.source !== draft ? (
                <div className="lean-actions">
                  <p>{t('The draft changed. Check for matches again.')}</p>
                  <button type="button" onClick={() => choose(preview.item)}>
                    {t('Refresh suggestions')}
                  </button>
                </div>
              ) : !preview.rows.length ? (
                <p role="status">
                  {t(
                    'No exact matches for the remaining blanks. Try another procedure or translate below.',
                  )}
                </p>
              ) : (
                <>
                  <ProposalList
                    reference={
                      preview.item.procedure_id +
                      ' · ' +
                      t('Revision') +
                      ' ' +
                      preview.item.revision
                    }
                    rows={preview.rows}
                    source={draft.language}
                    target={local.language}
                    selected={selected}
                    select={setSelected}
                  />
                  {!!available.length && (
                    <div className="lean-actions">
                      <button type="button" disabled={!selected.length} onClick={accept}>
                        {t('Add selected text to draft')}
                      </button>
                      <small>{t('Your existing text stays in place. Approval is separate.')}</small>
                    </div>
                  )}
                </>
              )}
            </>
          )}
          {task.busy && <p role="status">{t('Checking the approved revision…')}</p>}
          <LeanProblem message={task.error} />
        </fieldset>
      )}
    </div>
  );
}
