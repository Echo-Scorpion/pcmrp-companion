import { quoteNoticeText } from '../kanbanQuoteCheck';
import { priorHandoff, type Recorded } from './company';
import { useUiText } from '../interfaceLanguage';
import { useLayoutEffect, useRef, useState } from 'react';
import { runtimeContext } from '../../pilot/runtime';
import type { useLeanTask } from '../leanHooks';
import { LeanProblem } from '../LeanShared';
import {
  prepareReorder,
  reorderProblem,
  reorderError,
  unavailable,
  type Options,
  type ReorderPreview,
} from './reorder';

type Props = Omit<Options, 'signal' | 'note'> & { task: ReturnType<typeof useLeanTask> };

export function ReorderReview({
  preview,
  open,
  company = false,
}: {
  preview: Omit<ReorderPreview, 'display'>;
  open: () => void;
  company?: boolean;
}) {
  const t = useUiText();
  const [revealed, reveal] = useState(false);
  const [reviewed, check] = useState(false);
  const hidden = !!preview.bcc && !revealed;
  useLayoutEffect(() => {
    function hide() {
      if (document.hidden) {
        reveal(false);
        check(false);
      }
    }
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  return (
    <>
      {preview.warnings.map((warning, n) => (
        <p key={n} className="lean-caution">
          {quoteNoticeText(warning, t)}
        </p>
      ))}
      <label>
        {t('To')}
        <input value={preview.to} readOnly />
      </label>
      <label>
        {t('CC')}
        <input value={preview.cc || t('None')} readOnly />
      </label>
      <div className="lean-actions">
        <label>
          {t('BCC')}
          <input
            readOnly
            value={hidden ? t('Hidden until you review in private') : preview.bcc || t('None')}
          />
        </label>
        {preview.bcc && (
          <button
            type="button"
            aria-expanded={revealed}
            onClick={() => {
              reveal(!revealed);
              check(false);
            }}
          >
            {revealed ? t('Hide BCC') : t('Show BCC')}
          </button>
        )}
      </div>
      <small>
        {t(
          'Correct saved addresses on the card first. Only show private recipients where others cannot see your screen.',
        )}
      </small>
      <label>
        {t('Subject')}
        <input readOnly value={preview.subject} />
      </label>
      <label>
        {t('Reorder message')}
        <textarea rows={12} readOnly value={preview.message} />
      </label>
      <label className="lean-check">
        <input
          type="checkbox"
          disabled={hidden}
          checked={reviewed}
          onChange={(e) => check(e.target.checked)}
        />
        {t('I checked To, CC, BCC, the message, open orders and the remaining')} {preview.quantity}.
      </label>
      <div className="lean-actions">
        <button type="button" disabled={hidden || !reviewed} onClick={open}>
          {company ? t('Send reorder request') : t('Open unsent draft in classic Outlook')}
        </button>
      </div>
      <small>
        {company
          ? t(
              'Send this message once through company mail. The supplier must wait for an approved purchase order. This leaves stock and the refill unchanged.',
            )
          : t(
              'Outlook can store or sync drafts. Check recipients and edit the message there. Companion sends nothing, creates no order and leaves this refill unchanged.',
            )}
      </small>
    </>
  );
}

export function ReorderDraft({
  owner,
  session,
  row,
  task,
  placementDraft,
  onEdit,
  onRecord,
}: Props & { onEdit: (active: boolean) => void; onRecord: (entry: Recorded) => void }) {
  const t = useUiText();
  const [editing, edit] = useState(false);
  const [note, change] = useState('');
  const [preview, show] = useState<ReorderPreview>();
  const [status, report] = useState('');
  const [error, warn] = useState('');
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => active.current?.abort(), [row, placementDraft, session]);
  if (row.refill?.state !== 'requested' || row.refill.line) return null;
  const input = { owner, session, row, placementDraft, note };
  const blocked = reorderProblem(input);
  const problem = blocked && t(blocked);
  function close() {
    show(undefined);
    change('');
    edit(false);
    onEdit(false);
    report('');
    warn('');
  }
  function run(display: boolean) {
    if (task.busy || problem || active.current || (display && !preview)) return;
    const current = new AbortController();
    active.current = current;
    warn('');
    report(
      display
        ? t('Rechecking the card and incoming supply…')
        : t('Checking saved recipients and open orders…'),
    );
    void task.run(async (parent) => {
      const abort = () => current.abort();
      parent.addEventListener('abort', abort, { once: true });
      try {
        const options = { ...input, signal: current.signal };
        const runtime = await runtimeContext();
        if (
          runtime.mode !== 'service' ||
          !runtime.enrolled ||
          runtime.instanceId !== owner.context.instance_id
        )
          throw Error(unavailable);
        const existing = await priorHandoff(options);
        if (existing) {
          close();
          onRecord(existing);
          return;
        }
        if (display && preview) {
          await preview.display(options, true);
          if (!current.signal.aborted) {
            close();
            report(t('An editable draft opened in classic Outlook. Nothing was sent or ordered.'));
          }
        } else {
          const next = await prepareReorder(options);
          if (!current.signal.aborted) {
            show(next);
            report('');
          }
        }
      } catch (cause) {
        if (!current.signal.aborted) {
          close();
          warn(reorderError(cause, t));
        }
      } finally {
        parent.removeEventListener('abort', abort);
        if (active.current === current) active.current = null;
      }
    });
  }
  return (
    <section className="lean-stack tight" aria-label={t('Reorder email')}>
      {!editing ? (
        <div className="lean-stack tight">
          <div className="lean-actions">
            <button
              type="button"
              disabled={task.busy || !!problem}
              onClick={() => {
                close();
                edit(true);
                onEdit(true);
              }}
            >
              {t('Prepare reorder email')}
            </button>
          </div>
          <small>
            {problem ||
              t(
                'Review an unsent request for the remaining stock. Requires classic Outlook on the enrolled Windows desktop.',
              )}
          </small>
        </div>
      ) : (
        <fieldset className="lean-panel lean-stack tight" disabled={task.busy}>
          <legend>
            {t('Reorder request ·')} {row.card.source}
          </legend>
          <label>
            {t('Reorder note for the supplier (optional)')}
            <textarea
              value={note}
              rows={2}
              maxLength={600}
              onChange={(e) => {
                change(e.target.value);
                show(undefined);
                report('');
                warn('');
              }}
            />
          </label>
          <small>
            {t(
              'Use plain text without addresses or headers. Editing this note requires a new review.',
            )}
          </small>
          {problem && <p className="lean-caution">{problem}</p>}
          {preview && !problem && <ReorderReview preview={preview} open={() => run(true)} />}
          <div className="lean-actions">
            {!preview && (
              <button type="button" disabled={!!problem} onClick={() => run(false)}>
                {t('Review reorder message')}
              </button>
            )}
            <button type="button" onClick={close}>
              {t('Discard reorder draft')}
            </button>
          </div>
        </fieldset>
      )}
      {status && <small role="status">{status}</small>}
      <LeanProblem message={error} />
    </section>
  );
}
