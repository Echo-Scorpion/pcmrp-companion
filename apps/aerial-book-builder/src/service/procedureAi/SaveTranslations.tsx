import { useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ProcedureContent, ProcedureTranslation, SopTextMark } from '../generated/types.gen';
import { useUiLanguage, useUiText } from '../interfaceLanguage';
import { issueText } from '../interfaceLanguage/issue';
import type { LeanOwner } from '../leanClient';
import { FormattedText } from '../procedureFormatting/FormattedText';
import { languageCode, languageNameIn } from '../procedureWork';
import { ProposedField } from './TranslationReview';
import {
  acceptReview,
  emptyReview,
  prepareLanguage,
  readyToApply,
  reviewRows,
  type LanguagePlan,
  type PreparedLanguage,
} from './autoTranslation';
import { extraLanguages, translationPack } from './pack';
import { OptionalLanguages } from './OptionalLanguages';
import { LocalModels } from './useModel';
import './saveTranslations.css';

type Choice = ReturnType<typeof emptyReview>;

export function TranslationSettings({
  draft,
  change,
}: {
  draft: ProcedureContent;
  change: (translations: ProcedureTranslation[]) => void;
}) {
  const t = useUiText();
  const locale = useUiLanguage();
  const translations = draft.translations ?? [];
  if (!translations.length) return null;
  return (
    <fieldset className="lean-panel lean-stack tight">
      <legend>{t('Translate on save')}</legend>
      <div className="lean-actions">
        {translations.map((item, i) => (
          <label className="lean-check" key={i}>
            <input
              type="checkbox"
              checked={!!item.auto_translate_on_save}
              disabled={!languageCode.test(item.language) || item.language === draft.language}
              onChange={(e) =>
                change(
                  translations.map((local, index) =>
                    i === index
                      ? { ...local, auto_translate_on_save: e.target.checked || undefined }
                      : local,
                  ),
                )
              }
            />
            {languageCode.test(item.language)
              ? languageNameIn(item.language, locale)
              : t('Translation') + ' ' + (i + 1)}
          </label>
        ))}
      </div>
      <small>
        {t(
          'Select languages for this procedure. A ready model on this device suggests wording for blank or changed fields. You review every change before saving.',
        )}
      </small>
    </fieldset>
  );
}

function ReviewLanguage({
  result,
  choice,
  change,
  retry,
  downloading,
  languages,
}: {
  result: PreparedLanguage;
  choice: Choice;
  change: (next: Choice) => void;
  retry?: () => void;
  downloading: boolean;
  languages?: React.ReactNode;
}) {
  const t = useUiText();
  const { plan, issue } = result;
  const source = plan.draft.language,
    target = plan.local.language;
  const rows = useMemo(() => reviewRows(result, choice), [result, choice]);
  const plain = rows.filter((row) => !row.individual && row.proposed);
  function edit(index: number, text: string, marks?: SopTextMark[], keep = false) {
    const use = choice.use.filter((i) => i !== index);
    if (keep) use.push(index);
    change({ ...choice, use, edits: new Map(choice.edits).set(index, { text, marks }) });
  }
  return (
    <>
      {issue && (
        <div role="alert" className="lean-line lean-caution">
          <span>{issueText(issue, t)}</span>
          {retry && (
            <button type="button" onClick={retry} disabled={downloading}>
              {t('Retry')}
            </button>
          )}
        </div>
      )}
      {languages}
      <div className="lean-line">
        <strong>
          {t('Review on-device translation ·')} {source} {t('to')} {target}
        </strong>
        <div className="lean-actions">
          {!!plain.length && (
            <button
              type="button"
              onClick={() =>
                change({
                  ...choice,
                  use: [...new Set([...choice.use, ...plain.map((r) => r.index)])],
                })
              }
            >
              {t('Select plain titles and choices')}
            </button>
          )}
          <small role="status">
            {rows.filter((row) => row.proposed && choice.use.includes(row.index)).length +
              choice.warnings.size}{' '}
            {t('of')} {rows.length + plan.removed.length} {t('proposed fields selected')}
          </small>
        </div>
      </div>
      <div className="sop-language-list">
        {plan.removed.map(({ at, current, previous }) => (
          <fieldset className="lean-stack tight" key={'warning' + at}>
            <legend>
              {t('Step')} {at + 1} · {t('Warning')}
            </legend>
            <p className="lean-alert">
              {t('The source warning was removed. Check whether to keep the translated warning.')}
            </p>
            {previous && (
              <p>
                {t('Previous source')} <bdi lang={source}>{previous}</bdi>
              </p>
            )}
            <p>
              {t('Current translation')} <bdi lang={target}>{current}</bdi>
            </p>
            <div className="lean-actions">
              {(['keep', 'remove'] as const).map((action) => (
                <button
                  key={action}
                  type="button"
                  aria-pressed={choice.warnings.get(at) === action}
                  onClick={() =>
                    change({ ...choice, warnings: new Map(choice.warnings).set(at, action) })
                  }
                >
                  {action === 'keep' ? t('Keep this translation') : t('Remove translated warning')}
                </button>
              ))}
            </div>
          </fieldset>
        ))}
        {rows.map((row) => (
          <ProposedField
            key={row.index}
            row={row}
            source={source}
            target={target}
            checked={!!row.proposed && choice.use.includes(row.index)}
            toggle={() =>
              change({
                ...choice,
                use: choice.use.includes(row.index)
                  ? choice.use.filter((i) => i !== row.index)
                  : [...choice.use, row.index],
              })
            }
            change={(text, marks) => edit(row.index, text, marks)}
            comparison={
              <>
                {row.previous && row.previous !== row.original && (
                  <small>
                    {t('Previous source')} <bdi lang={source}>{row.previous}</bdi>
                  </small>
                )}
                {!!row.current.trim() && (
                  <>
                    <small>{t('Current translation')}</small>
                    <p
                      lang={target}
                      dir="auto"
                      className={row.field === 'Warning' ? 'lean-alert' : undefined}
                    >
                      <FormattedText text={row.current} marks={row.currentMarks} />
                    </p>
                    <button
                      type="button"
                      onClick={() => edit(row.index, row.current, row.currentMarks, true)}
                    >
                      {t('Keep this translation')}
                    </button>
                  </>
                )}
              </>
            }
          />
        ))}
      </div>
    </>
  );
}

type Request = { plans: LanguagePlan[]; owner: LeanOwner };
type Props = Request & { close: () => void; apply: (next: ProcedureContent) => void };

export function SaveDialog({ plans, owner, close, apply }: Props) {
  const t = useUiText();
  const locale = useUiLanguage();
  const title = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const models = useContext(LocalModels);
  const [ready] = useState(() => [...models, translationPack(owner)]);
  const [results, show] = useState<(PreparedLanguage | undefined)[]>(() =>
    plans.map(() => undefined),
  );
  const [choices, update] = useState(() => plans.map(() => emptyReview()));
  const [index, choose] = useState(0);
  const [work, start] = useState(() => plans.map((_, i) => i));
  const [failed, warn] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const current = useCallback(
    () => !!modal.current?.open && owner.supervise && owner.valid() && !document.hidden,
    [owner],
  );
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    const hide = () => {
      if (document.hidden) close();
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      dialog.close();
    };
  }, [close]);
  useLayoutEffect(() => {
    const controller = new AbortController();
    pending.current = controller;
    // Serial execution leaves memory for the editor and avoids loading two
    // local models simultaneously. Every review remains keyed to its language.
    async function prepare() {
      await Promise.resolve();
      for (const i of work) {
        const result = await prepareLanguage(plans[i], ready, controller.signal, current);
        if (controller.signal.aborted || !current()) return;
        show((old) => old.map((v, n) => (n === i ? result : v)));
      }
    }
    void prepare().catch(() => {
      if (!controller.signal.aborted) close();
    });
    return () => controller.abort();
  }, [work, ready, current, plans, close]);
  const result = results[index];
  const complete = results.map((r, i) => !!r && readyToApply(r, choices[i]));
  const busy = results.some((r) => !r);
  function retry() {
    if (!current() || busy) return;
    show((old) => old.map((r, i) => (i === index ? undefined : r)));
    start([index]);
  }
  function confirm() {
    try {
      if (downloading || !pending.current || !complete.every(Boolean)) return;
      const ready = results.filter((row): row is PreparedLanguage => !!row);
      apply(acceptReview(plans[0].draft, ready, choices, pending.current.signal, current));
    } catch {
      warn(true);
    }
  }
  return createPortal(
    <dialog
      ref={modal}
      aria-labelledby={title}
      className="lean-area sop-automatic-review"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="lean-heading">
        <h2 id={title}>{t('Review translations before saving')}</h2>
        <button type="button" onClick={close}>
          {t('Back to draft')}
        </button>
      </header>
      <div className="lean-body lean-stack">
        <p>
          {t(
            'Review each language. Select the wording to use, then save the updated draft. Approval is still required.',
          )}
        </p>
        <div className="lean-actions">
          {plans.map(({ local }, i) => (
            <button
              type="button"
              aria-pressed={index === i}
              key={local.language}
              disabled={downloading}
              onClick={() => choose(i)}
            >
              {languageNameIn(local.language, locale)}
              {complete[i] ? ' ✓' : !results[i] ? ' …' : ''}
            </button>
          ))}
        </div>
        {result ? (
          <ReviewLanguage
            result={result}
            key={result.plan.local.language}
            choice={choices[index]}
            change={(next) => update((old) => old.map((item, i) => (i === index ? next : item)))}
            retry={!busy && result.issue ? retry : undefined}
            downloading={downloading}
            languages={
              !busy &&
              result.issue &&
              extraLanguages(result.plan.draft.language, result.plan.local.language) ? (
                <OptionalLanguages owner={owner} ready={retry} onPendingChange={setDownloading} />
              ) : undefined
            }
          />
        ) : (
          <p role="status">
            {t('Preparing translations…')} {languageNameIn(plans[index].local.language, locale)}
          </p>
        )}
        {failed && (
          <p role="alert">
            {t(
              'The draft or your access changed. Discard these suggestions and reopen the translation.',
            )}
          </p>
        )}
      </div>
      <footer className="lean-actions">
        <button type="button" onClick={close}>
          {t('Discard translations')}
        </button>
        <button
          type="button"
          className="lean-primary"
          disabled={downloading || failed || !complete.every(Boolean)}
          onClick={confirm}
        >
          {t('Add reviewed translations to draft')}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
