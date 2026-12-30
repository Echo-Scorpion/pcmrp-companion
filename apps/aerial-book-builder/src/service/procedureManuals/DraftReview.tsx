import { formatUi, issueText } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { controlledClient } from '../controlledClient';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanTask } from '../leanHooks';
import InstructionSourcePreview from '../InstructionSourcePreview';
import { checkDraft, sendDraft, type CheckedDraft, type DraftChecks } from './submit';
import type { ApprovedEntry } from './migration';

type Props = {
  owner: LeanOwner;
  entries: ApprovedEntry[];
  total: number;
  finish: (saved: string[]) => void;
};
type Entry = ApprovedEntry & { checked?: CheckedDraft; problem?: string };

export default function DraftReview({ owner, entries, total, finish }: Props) {
  const t = useUiText();
  const [rows, set] = useState<Entry[]>(entries);
  const [saved, done] = useState<string[]>([]);
  const [selected, pick] = useState<string[]>([]);
  const [progress, tell] = useState<{
    action: 'Checking reviewers ·' | 'Sending draft for review ·';
    code: string;
  }>();
  const [open, expand] = useState<string>();
  const task = useLeanTask();
  const pending = rows.filter(({ source }) => !saved.includes(source.code));
  const ready = pending.filter((row) => row.checked && selected.includes(row.source.code));
  const skipped = total - entries.length;
  function checks(signal: AbortSignal): DraftChecks {
    const client = controlledClient('documents', owner.context, owner.lost);
    return {
      t,
      author: owner.context.actor_sid,
      valid: () =>
        !!owner.documents && !!owner.superviseDocuments && owner.supervise && owner.valid(),
      read: ({ code, revision }) => client.read({ code, revision }, signal),
      reviewers: (scope) => lean.sopReviewers(owner, { scope }, signal),
    };
  }
  function check() {
    pick([]);
    void task.run(
      async (signal) => {
        const api = checks(signal);
        const results: Entry[] = [];
        for (const { content, source, existing } of rows) {
          signal.throwIfAborted();
          const entry = { content, source, existing };
          if (saved.includes(source.code)) {
            results.push(entry);
            continue;
          }
          tell({ action: 'Checking reviewers ·', code: source.code });
          try {
            const checked = await checkDraft(content, source, api, signal);
            results.push({ ...entry, checked });
          } catch (error) {
            signal.throwIfAborted();
            if (!api.valid()) throw error;
            results.push({
              ...entry,
              problem: error instanceof Error ? issueText(error, t) : t('Check this original.'),
            });
          }
        }
        return results;
      },
      (result) => {
        set(result);
        tell(undefined);
      },
    );
  }
  function send() {
    if (!ready.length || task.busy) return;
    void task.run(
      async (signal) => {
        const api = checks(signal);
        for (const { checked } of ready) {
          if (!checked) continue;
          tell({ action: 'Sending draft for review ·', code: checked.source.code });
          await sendDraft(
            checked,
            api,
            (command, replay) => lean.saveProcedure(owner, command, signal, replay),
            (id) => done((previous) => [...new Set([...previous, id])]),
            signal,
          );
        }
      },
      () => {
        tell(undefined);
        pick([]);
      },
    );
  }
  return (
    <section className="lean-stack">
      <h3>{t('Review procedure drafts')}</h3>
      <p>
        {t(
          'After approval, the current instruction will show its manual to readers with Documents access. Training requires reassessment. Each new ID starts at revision 1. Existing procedures are never overwritten.',
        )}
      </p>
      {skipped > 0 && (
        <p role="status" className="lean-caution">
          {skipped}{' '}
          {t(
            'files excluded or without a matching current approval. Check those files in Documents before trying them again.',
          )}
        </p>
      )}
      <fieldset disabled={task.busy} className="lean-stack">
        {rows.map((row, i) => {
          const { source, content, checked, existing } = row;
          const id = source.code;
          const sent = saved.includes(id);
          const step = content.steps[0];
          return (
            <section className="lean-panel lean-stack tight" key={id}>
              <h4>
                {id} · {content.title}
              </h4>
              <p>
                {existing ? t('Already approved') : t('Original approved and verified')}{' '}
                {t('· Documents revision')} {source.revision} · {content.station} ·{' '}
                {content.language}
              </p>
              <small>
                {[content.folder, content.tags?.join(', '), content.review_on]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
              <p>
                {t('Reason ·')} {content.revision_note}
              </p>
              {sent ? (
                <strong role="status">
                  {t('Draft saved ·')} {id} {t('revision 1')}
                </strong>
              ) : (
                <>
                  <div className="lean-actions">
                    <button
                      type="button"
                      aria-expanded={open === id}
                      onClick={() => expand(open === id ? undefined : id)}
                    >
                      {open === id ? t('Close original') : t('Review original')} · {id}
                    </button>
                  </div>
                  {open === id && (
                    <InstructionSourcePreview owner={owner} pinned selection={source} />
                  )}
                  {(['instruction', 'expected'] as const).map((key) => (
                    <label key={key}>
                      {key === 'instruction' ? t('Instruction') : t('Expected result')} · {id}
                      <textarea
                        maxLength={1200}
                        rows={2}
                        value={step[key]}
                        onChange={(event) => {
                          const changed = { ...step, [key]: event.target.value };
                          set(
                            rows.map((item, index) =>
                              index === i
                                ? { source, existing, content: { ...content, steps: [changed] } }
                                : item,
                            ),
                          );
                          pick(selected.filter((code) => code !== id));
                          task.clearError();
                        }}
                      />
                    </label>
                  ))}
                  {row.problem && (
                    <p role="alert" className="lean-caution">
                      {row.problem}
                    </p>
                  )}
                  {checked && (
                    <>
                      <strong>
                        {t('Review ·')} {checked.route.route}
                      </strong>
                      {checked.route.rules && <p>{checked.route.rules}</p>}
                      <label className="lean-check">
                        <input
                          type="checkbox"
                          checked={selected.includes(id)}
                          onChange={(event) =>
                            pick(
                              event.target.checked
                                ? [...selected, id]
                                : selected.filter((code) => code !== id),
                            )
                          }
                        />
                        {t('I checked the original and wording for')} {id}
                        {t('. Send this draft for review.')}
                      </label>
                    </>
                  )}
                </>
              )}
            </section>
          );
        })}
        {task.busy && progress && (
          <p role="status">
            {t(progress.action)} {progress.code}
          </p>
        )}
        {task.error && (
          <p role="alert" className="lean-problem">
            {task.error}
          </p>
        )}
        <div className="lean-actions">
          {!!pending.length && (
            <button type="button" onClick={check}>
              {t('Check approval rules')}
            </button>
          )}
          {!!pending.length && (
            <button type="button" className="lean-primary" disabled={!ready.length} onClick={send}>
              {t('Send')} {ready.length} {ready.length === 1 ? t('draft') : t('drafts')}{' '}
              {t('for review')}
            </button>
          )}
          <button type="button" onClick={() => finish(saved)}>
            {saved.length === rows.length
              ? t('Finish this group')
              : pending.length === 1
                ? t('Finish group without 1 unsent')
                : formatUi(t('Finish group without {count} unsent'), { count: pending.length })}
          </button>
        </div>
      </fieldset>
    </section>
  );
}
