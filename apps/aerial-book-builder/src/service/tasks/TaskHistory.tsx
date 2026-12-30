import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { History } from 'lucide-react';
import { Attachment } from '../SopMedia';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanDraft } from '../leanDrafts';
import { useLeanData, useLeanTask } from '../leanHooks';
import { LeanImage, LeanPager, LeanProblem, LeanLoading } from '../LeanShared';
import { taskTimestamp } from './taskDisplay';
import { taskKey, tasks, type TaskEvent, type TaskItem } from './taskClient';

const events = {
  started: 'Started',
  moved: 'Handed off',
  failed: 'Failed check',
  done: 'Passed',
  cancelled: 'Cancelled',
} as const;

function Resolve({
  item,
  record,
  owner,
  saved,
}: {
  item: TaskItem;
  record: string;
  owner: LeanOwner;
  saved: (notice: string) => void;
}) {
  const t = useUiText();
  const [reason, setReason, discard] = useLeanDraft(
    ['resolution', item.procedure_id, record, item.revision],
    '',
  );
  const task = useLeanTask();
  return (
    <fieldset className="lean-stack" disabled={task.busy}>
      <label>
        {t('What did you fix or verify?')}
        <textarea
          required
          maxLength={1200}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={t('Example — Replaced the loose fixture. Ready for another check.')}
        />
      </label>
      <LeanProblem message={task.error} />
      <div className="lean-actions">
        <button
          type="button"
          disabled={!reason.trim() || task.busy}
          className="lean-primary"
          onClick={() =>
            void task.run(
              (signal) =>
                lean.resolve(
                  owner,
                  {
                    procedure_id: item.procedure_id,
                    revision: item.revision,
                    record_id: record,
                    resolution: reason.trim(),
                  },
                  signal,
                  discard,
                ),
              () => {
                discard();
                saved(
                  t(
                    'Resolution saved. The employee must check again before turning the card green.',
                  ),
                );
              },
            )
          }
        >
          {t('Resolve hold for recheck')}
        </button>
        <small>{t('This keeps the failure in history. A new passing check is still due.')}</small>
      </div>
    </fieldset>
  );
}

function Entry({
  entry,
  item,
  owner,
  saved,
}: {
  entry: TaskEvent;
  item: TaskItem;
  owner: LeanOwner;
  saved: (notice: string) => void;
}) {
  const t = useUiText();
  return (
    <article className="task-entry lean-stack tight">
      <div>
        <h4 className={entry.action === 'failed' ? 'lean-alert' : undefined}>
          {t(events[entry.action])} · {entry.actor.name}
          {entry.quick_complete && ' · ' + t('Quick completion')}
          {entry.action === 'moved' && ' ' + t('to') + ' ' + entry.worker.name}
        </h4>
        <small>
          {taskTimestamp(entry.at, item.schedule.zone)}
          {entry.serial && ' · ' + t('Serial') + ' ' + entry.serial}
          {entry.language && ' · ' + entry.language}
          {entry.record_id && ' · ' + entry.record_id}
        </small>
      </div>
      {entry.stopped && <p className="lean-caution">{t('Stopped early after a failed check.')}</p>}
      {entry.answers.map((answer) => (
        <div
          className={entry.failed.includes(answer.step) ? 'lean-alert' : undefined}
          key={answer.step}
        >
          <b>
            {answer.step} · {answer.title}
          </b>{' '}
          · {answer.value} {answer.unit}
          {entry.failed.includes(answer.step) && <strong> {t('· Failed')}</strong>}
          {answer.comment && (
            <p className="task-note" dir="auto">
              {answer.comment}
            </p>
          )}
          {answer.evidence && (
            <figure>
              {owner.supervise && entry.record_id && (
                <div className="sop-media-box">
                  <Attachment
                    owner={owner}
                    link={{ procedure_id: item.procedure_id, revision: item.revision }}
                    recordId={entry.record_id}
                    media={answer.evidence}
                  />
                </div>
              )}
              <figcaption>
                {t('Step photo ·')} {answer.evidence.alt}
              </figcaption>
            </figure>
          )}
        </div>
      ))}
      {entry.note && <p className="task-note">{entry.note}</p>}
      {entry.photo && (
        <figure>
          <LeanImage photo={entry.photo} />
          <figcaption>{entry.photo.alt}</figcaption>
        </figure>
      )}
      {entry.resolution && (
        <div>
          <p>
            <strong>{t('Hold resolved')}</strong> · {entry.resolution}
          </p>
          <small>
            {entry.resolved_by?.name} ·{' '}
            {entry.resolved_at && taskTimestamp(entry.resolved_at, item.schedule.zone)}
          </small>
        </div>
      )}
      {owner.supervise && entry.action === 'failed' && !entry.resolution && entry.record_id && (
        <Resolve owner={owner} item={item} record={entry.record_id} saved={saved} />
      )}
    </article>
  );
}

export default function TaskHistory({
  owner,
  item,
  next,
  saved,
}: {
  owner: LeanOwner;
  item: TaskItem;
  next: number | null;
  saved: (notice: string) => void;
}) {
  const t = useUiText();
  const [offset, page] = useState(0);
  const older = useLeanData(owner, tasks.detail, { ...taskKey(item), offset }, offset > 0);
  const entries = offset ? older.data?.item.history : item.history;
  return (
    <section className="lean-panel lean-stack task-history">
      <h3>
        <History size={18} aria-hidden /> {t('Task history')}
      </h3>
      {!entries ? (
        <LeanLoading {...older} />
      ) : offset && older.data?.item.event !== item.event ? (
        <LeanProblem message={t('The history changed. Refresh to see the latest check.')} />
      ) : (
        entries.map((entry) => (
          <Entry key={entry.event} owner={owner} item={item} entry={entry} saved={saved} />
        ))
      )}
      <LeanPager
        size={10}
        offset={offset}
        next={offset ? (older.data?.next_offset ?? null) : next}
        onPage={page}
      />
      <div className="task-entry">
        <p>
          <b>
            {t('Assigned to')} {item.original_worker.name}
          </b>{' '}
          {t('by')} {item.assigned_by.name}
        </p>
        <small>
          {taskTimestamp(item.assigned_at, item.schedule.zone)} · {item.procedure_id}{' '}
          {t('· Revision')} {item.revision}
        </small>
      </div>
    </section>
  );
}
