import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ClipboardCheck } from 'lucide-react';
import type { ProcedureContent, SopReviewers } from '../service/generated/types.gen';
import { useUiLanguage, useUiText } from '../service/interfaceLanguage';
import { destinationFolder } from '../service/procedureSites/site';
import { leanId, leanLabel } from '../service/leanValues';
import { contentIssue, newProcedure } from '../service/procedureWork';
import { addFiles } from '../service/procedureMediaStudio/stage';
import { Details, type Location } from './Details';
import { Step } from './Step';
import { Review } from './Review';
import { Demonstration } from './Video';
import { keepReferenced, normalized, type Work } from './draft';
import {
  MobileIssue,
  prepareDraft,
  readReview,
  sendDraft,
  type Issue,
  type Plan,
} from './requests';
import { usePrivateDraft } from './usePrivateDraft';
import { useWords } from './labels';
import type { Phone } from '../capture/requests';
import { pairedLocation, type PairedSource } from './pairedSource';

type Props = {
  access: SopReviewers;
  close: (reason?: Issue) => void;
  done: (reference: string, revision: string) => void;
  paired?: PairedSource;
  phone?: Phone;
};
type Page = 'details' | 'steps' | 'video' | 'review';

export function Editor({ access, close, done, paired, phone }: Props) {
  const t = useWords(),
    ui = useUiText(),
    language = useUiLanguage();
  const [work, setWork] = useState<Work>(() =>
    paired
      ? {
          content: { ...paired.content, revision_note: '' },
          files: paired.files,
        }
      : {
          content: { ...newProcedure({}), language, revision_note: t('first') },
          files: {},
        },
  );
  const { content, files } = work;
  const [location, place] = useState<Location>(() =>
    paired
      ? pairedLocation(paired.content, access)
      : {
          site: access.sites?.length === 1 ? access.sites[0] : '',
          folder: '',
          tags: '',
        },
  );
  const [at, focus] = useState(0);
  const [page, show] = useState<Page>('details');
  const [review, setReview] = useState<SopReviewers>();
  const [pending, retain] = useState<Plan>();
  const [confirm, ask] = useState(false);
  const [error, warn] = useState('');
  const [busy, progress] = useState('');
  const active = useRef<AbortController | null>(null);
  const { masked, check, retry, touch } = usePrivateDraft(
    access,
    active,
    close,
    phone,
    (revision) => {
      if (paired && revision === String(BigInt(paired.expected_revision) + 1n))
        done(paired.content.procedure_id, revision);
      else close('expired');
    },
  );
  const heading = useRef<HTMLDivElement>(null);
  const waiting = !!pending,
    hasIssue = !!error,
    loading = !!busy;
  useLayoutEffect(() => {
    if (!masked) {
      heading.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }, [page, at, masked, confirm, waiting, hasIssue, loading]);

  function navigate(next: Page, step?: number) {
    warn('');
    if (typeof step === 'number') focus(step);
    if (next !== 'review') setReview(undefined);
    show(next);
  }

  function change(next: ProcedureContent, local = files, step?: number) {
    setWork(keepReferenced(next, local));
    if (step !== undefined) navigate('steps', step);
  }

  function start(video: boolean) {
    const folder = access.sites
      ? destinationFolder(location.site, location.folder)
      : location.folder.trim();
    const draft = paired ? content : normalized({ ...content, folder }, location.tags);
    if (!leanId.test(draft.procedure_id)) return warn(t('referenceHint'));
    if ((access.sites && !folder) || (folder && !leanLabel(folder)))
      return warn(t('site') + ' · ' + t('folder'));
    const issue = contentIssue(draft, ui);
    if (issue && issue.step == null) return warn(issue.message);
    change(draft);
    navigate(video ? 'video' : 'steps');
  }

  async function inspect() {
    if (active.current || masked) return;
    const draft = paired ? content : normalized(content, location.tags);
    const issue = contentIssue(draft, ui);
    if (issue) {
      navigate(issue.step == null ? 'details' : 'steps', issue.step);
      warn(issue.message);
      return;
    }
    const task = new AbortController();
    active.current = task;
    warn('');
    progress(t('verify'));
    try {
      const preview = await readReview(draft, task.signal, access.context, fetch, paired?.ticket);
      task.signal.throwIfAborted();
      change(draft);
      setReview(preview);
      navigate('review');
    } catch (error) {
      if (task.signal.aborted) return;
      const issue = error instanceof MobileIssue ? error.code : 'retry';
      if (issue === 'access' || issue === 'expired') return close(issue);
      if (issue === 'conflict' || issue === 'changed') navigate('details');
      warn(t(paired && issue === 'conflict' ? 'staleEdit' : issue));
    } finally {
      active.current = null;
      progress('');
    }
  }

  async function save(assigned: string[]) {
    if (active.current || !review || masked) return;
    const task = new AbortController();
    active.current = task;
    warn('');
    progress(t('verify'));
    let plan = pending;
    try {
      plan ??= await prepareDraft(review, content, files, assigned, paired);
      task.signal.throwIfAborted();
      const result = await sendDraft(plan, task.signal, (n, count) =>
        progress(n ? t('sending') + ' · ' + n + '/' + count : t('saving')),
      );
      done(result.reference, result.revision);
    } catch (error) {
      const code = error instanceof MobileIssue ? error.code : 'retry';
      if (code === 'access' || code === 'expired') return close(code);
      if (plan?.attempted && (code === 'retry' || task.signal.aborted)) {
        retain(plan);
        return;
      }
      retain(undefined);
      if (['changed', 'conflict'].includes(code)) navigate('details');
      warn(t(task.signal.aborted ? 'paused' : paired && code === 'conflict' ? 'staleEdit' : code));
    } finally {
      active.current = null;
      progress('');
    }
  }

  return (
    <main className="mobile-draft" onPointerDown={touch} onKeyDown={touch} onInput={touch}>
      {masked && (
        <div role="status" className="mobile-panel">
          {t(retry ? 'standby' : 'checking')}
          {retry && (
            <button type="button" onClick={() => void check()}>
              {t('again')}
            </button>
          )}
        </div>
      )}
      <div tabIndex={-1} ref={heading} hidden={masked} className="mobile-stack">
        {error && <p role="alert">{error}</p>}
        {busy && (
          <div className="mobile-panel">
            <strong role="status">{busy}</strong>
            <button type="button" onClick={() => active.current?.abort()}>
              {t('stop')}
            </button>
          </div>
        )}
        {confirm ? (
          <section className="mobile-panel">
            <h1>{t('discard')}</h1>
            {pending && <p role="alert">{t('unknown')}</p>}
            <button type="button" onClick={() => ask(false)}>
              {t('keep')}
            </button>
            <button type="button" onClick={() => close()}>
              {t('confirm')}
            </button>
          </section>
        ) : !busy && pending ? (
          <div className="mobile-panel">
            <p role="alert">{t('unknown')}</p>
            <button type="button" className="primary" onClick={() => void save([])}>
              {t('verifySave')}
            </button>
          </div>
        ) : (
          !pending && (
            <fieldset disabled={!!busy} hidden={!!busy} className="mobile-stack">
              {page === 'details' && (
                <Details
                  draft={content}
                  revision={paired?.expected_revision}
                  view={access}
                  location={location}
                  place={place}
                  change={(fields) => change({ ...content, ...fields })}
                  start={start}
                />
              )}
              {page === 'video' && (
                <Demonstration
                  masked={masked}
                  draft={content}
                  back={() => navigate('steps')}
                  apply={(content, at, items) => change(content, addFiles(files, items), at)}
                />
              )}
              {page === 'steps' && (
                <>
                  <div className="mobile-location">
                    <button type="button" onClick={() => navigate('details')}>
                      {t('details')}
                    </button>
                    <strong>
                      {content.procedure_id} · {content.title}
                    </strong>
                  </div>
                  <nav className="mobile-step-nav" aria-label={t('steps')}>
                    <button
                      type="button"
                      disabled={at === 0}
                      aria-label={t('step') + ' ' + at}
                      onClick={() => navigate('steps', at - 1)}
                    >
                      <ChevronLeft />
                    </button>
                    <select
                      value={at}
                      aria-label={t('step')}
                      onChange={(e) => navigate('steps', Number(e.target.value))}
                    >
                      {content.steps.map((step, n) => (
                        <option value={n} key={n}>
                          {t('step')} {n + 1} / {content.steps.length} · {step.title}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={at === content.steps.length - 1}
                      aria-label={t('step') + ' ' + (at + 2)}
                      onClick={() => navigate('steps', at + 1)}
                    >
                      <ChevronRight />
                    </button>
                  </nav>
                  <Step
                    key={at}
                    {...work}
                    paired={!!paired}
                    at={at}
                    masked={masked}
                    change={change}
                    video={() => navigate('video')}
                  />
                  <button
                    type="button"
                    className="primary mobile-next"
                    onClick={() => void inspect()}
                  >
                    <ClipboardCheck />
                    {t('preview')}
                  </button>
                </>
              )}
              {page === 'review' && review && (
                <Review
                  {...work}
                  view={review}
                  assignedReviewers={paired?.approvers}
                  edit={(step) => navigate(step == null ? 'details' : 'steps', step)}
                  save={(picks) => void save(picks)}
                />
              )}
            </fieldset>
          )
        )}
        {!busy && !confirm && (
          <button type="button" className="mobile-leave" onClick={() => ask(true)}>
            {t('close')}
          </button>
        )}
      </div>
    </main>
  );
}
