import { useLayoutEffect, useRef, useState } from 'react';
import { runtimeContext } from '../../pilot/runtime';
import type { KanbanReorderRecord } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import type { useLeanTask } from '../leanHooks';
import { LeanProblem } from '../LeanShared';
import { checkCompany, reviewCompany, type CompanyView, type Recorded } from './company';
import { reorderProblem, type Options } from './reorder';
import { ReorderDraft, ReorderReview } from './ReorderDraft';

type Props = Omit<Options, 'signal' | 'note'> & {
  task: ReturnType<typeof useLeanTask>;
  previous?: Recorded;
  onRecord: (entry: Recorded) => void;
};
const statuses = {
  accepted: 'Reorder email accepted by the company relay. Supplier delivery is unconfirmed.',
  refused:
    'The mail service refused this message. Contact your administrator before using a draft.',
  uncertain:
    'Email status is uncertain. Do not send again. Give the operation ID to your administrator.',
  blocked:
    'The check stopped before the message was submitted. Review access and the current refill.',
} as const;

export function CompanyMailStatus({ record }: { record: KanbanReorderRecord }) {
  const t = useUiText();
  return (
    <small role="status">
      {t(statuses[record.status])} {t('Reorder email operation')} <code>{record.operation_id}</code>
    </small>
  );
}

export function CompanyReorder(props: Props) {
  const { row, session, owner, task, placementDraft } = props;
  const t = useUiText();
  const [view, show] = useState<CompanyView>();
  const [error, warn] = useState(false);
  const [outlook, drafting] = useState(false);
  const [progress, report] = useState<'check' | 'send'>();
  const work = useRef<AbortController | null>(null);
  const blocked = reorderProblem({ ...props, note: '' }) || row.pending;
  useLayoutEffect(() => {
    show((state) => (state?.status === 'ready' ? undefined : state));
    return () => work.current?.abort();
  }, [row, session, placementDraft]);
  if (row.refill?.state !== 'requested' || row.refill.line) return null;
  const recorded = props.previous;
  const ready = !recorded && view?.status === 'ready' ? view : undefined;

  function run(action: 'review' | 'send' | 'check') {
    if (
      blocked ||
      task.busy ||
      work.current ||
      (action === 'send' && !ready) ||
      (action === 'check' && !recorded)
    )
      return;
    const token = new AbortController();
    work.current = token;
    warn(false);
    report(action === 'send' ? 'send' : 'check');
    void task.run(async (parent) => {
      const abort = () => token.abort();
      parent.addEventListener('abort', abort, { once: true });
      try {
        const input = { ...props, signal: token.signal };
        const runtime = await runtimeContext();
        token.signal.throwIfAborted();
        if (
          runtime.mode !== 'service' ||
          !runtime.enrolled ||
          runtime.instanceId !== owner.context.instance_id
        )
          throw Error('Company mail unavailable');
        const next =
          action === 'send' && ready
            ? await ready.submit(input, crypto.randomUUID(), true)
            : action === 'check' && recorded
              ? await checkCompany(input, recorded.operation_id)
              : await reviewCompany(input);
        if (!token.signal.aborted && owner.valid()) {
          if ('operation_id' in next && next.status !== 'changed') props.onRecord(next);
          show(next);
        }
      } catch {
        if (!token.signal.aborted) {
          if (!recorded) show(undefined);
          warn(true);
        }
      } finally {
        parent.removeEventListener('abort', abort);
        if (work.current === token) {
          work.current = null;
          report(undefined);
        }
      }
    });
  }
  return (
    <>
      {!outlook && (!blocked || recorded) && (
        <section className="lean-stack tight" aria-label={t('Company reorder email')}>
          {ready ? (
            <fieldset disabled={task.busy} className="lean-panel lean-stack tight">
              <legend>
                {t('Reorder request ·')} {row.card.source}
              </legend>
              <ReorderReview company preview={ready.preview} open={() => run('send')} />
              <button type="button" onClick={() => show(undefined)}>
                {t('Close email review')}
              </button>
            </fieldset>
          ) : recorded ? (
            <>
              <CompanyMailStatus record={recorded} />
              <small>
                {t('Email status for refill event')} {recorded.event}
              </small>
              <div className="lean-actions">
                <button
                  type="button"
                  disabled={task.busy || !!blocked}
                  onClick={() => run('check')}
                >
                  {t('Check email status')}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="lean-actions">
                <button type="button" disabled={task.busy} onClick={() => run('review')}>
                  {t('Review company email')}
                </button>
              </div>
              <small>
                {view?.status === 'disabled'
                  ? t(
                      'Company mail is unavailable for these recipients. Check with your administrator or use an unsent draft.',
                    )
                  : view?.status === 'changed'
                    ? t(
                        'Review expired or supply changed. Reopen the company email and check the current details.',
                      )
                    : t(
                        'Review a request for the remaining stock using the approved company mail service.',
                      )}
              </small>
            </>
          )}
          {progress && (
            <small role="status">
              {progress === 'send'
                ? t('Submitting once and checking email status…')
                : t('Checking the company mail service…')}
            </small>
          )}
          {error && (
            <LeanProblem
              message={t(
                'Recheck the refill, recipients, access and incoming orders before reviewing this message again.',
              )}
            />
          )}
        </section>
      )}
      {!ready && recorded?.status !== 'accepted' && recorded?.status !== 'uncertain' && (
        <ReorderDraft {...props} onEdit={drafting} />
      )}
    </>
  );
}
