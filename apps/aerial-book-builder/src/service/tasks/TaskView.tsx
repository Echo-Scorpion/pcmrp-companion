import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { AlertTriangle, Check, Play, Printer } from 'lucide-react';
import type { LeanOwner } from '../leanClient';
import { useLeanDraft } from '../leanDrafts';
import { useLeanData, useLeanTask } from '../leanHooks';
import { LeanLoading, LeanProblem } from '../LeanShared';
import { operationText } from '../procedureWork';
import { taskKey, taskRun, tasks, type TaskChange, type TaskDetail } from './taskClient';
import { cadence, dueLabel, formatDate, stateLabel } from './taskDisplay';
import { EmployeeChoices } from './TaskAssignment';
import TaskCards from './TaskCards';
import { mayPrintCard } from './taskCardPrint';
import TaskHistory from './TaskHistory';
import TaskRun from './TaskRun';

type Props = {
  owner: LeanOwner;
  detail: TaskDetail;
  saved: (notice: string) => void;
};

function Manage({ owner, detail, saved }: Props) {
  const t = useUiText();
  const { item } = detail;
  const [open, show] = useState(false);
  const picker = useLeanData(owner, tasks.options, {}, open);
  const [change, setChange, discard] = useLeanDraft<TaskChange>(
    ['task-change', item.task_id, item.due_on, item.event],
    { ...taskKey(item), expected_event: item.event, action: 'move', reason: '' },
  );
  const task = useLeanTask();
  const canCancel =
    !item.was_started && !item.missed && Date.parse(item.due_at) > Date.parse(detail.now);
  const moving = change.action === 'move';
  const stop = change.action === 'stop';
  const staleCancellation = !moving && !canCancel;
  const available = picker.data?.employees.some(
    (p) => p.sid === change.worker_sid && p.sid !== item.worker.sid,
  );
  const valid = change.reason.trim() && (moving ? available : canCancel);
  const action = moving
    ? t('Hand off this check')
    : stop
      ? t('Stop remaining dates')
      : t('Cancel this check');
  return (
    <details className="lean-panel" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>{canCancel ? t('Hand off or cancel work') : t('Hand off this check')}</summary>
      {open && (
        <fieldset disabled={task.busy} className="lean-stack">
          <div className="lean-fields">
            <label>
              {t('Change')}
              <select
                value={staleCancellation ? '' : change.action}
                aria-invalid={staleCancellation}
                onChange={(e) =>
                  setChange({
                    ...change,
                    action: e.target.value as TaskChange['action'],
                    worker_sid: undefined,
                  })
                }
              >
                {staleCancellation && (
                  <option value="" disabled>
                    {t('Change')}
                  </option>
                )}
                <option value="move">{t('Hand off this check')}</option>
                {canCancel && <option value="cancel">{t('Cancel only this date')}</option>}
                {canCancel && item.schedule.repeat !== 'once' && (
                  <option value="stop">{t('Stop from this date on')}</option>
                )}
              </select>
            </label>
            {moving && (
              <label>
                {t('New employee')}
                <select
                  value={available ? change.worker_sid : ''}
                  aria-invalid={!!picker.data && !!change.worker_sid && !available}
                  onChange={(e) => setChange({ ...change, worker_sid: e.target.value })}
                >
                  <option value="">{t('Choose an employee')}</option>
                  <EmployeeChoices people={picker.data?.employees ?? []} omit={item.worker.sid} />
                </select>
              </label>
            )}
          </div>
          {moving && !picker.data && <LeanLoading {...picker} />}
          {moving && picker.data && change.worker_sid && !available && (
            <LeanProblem message={t('Check employee access or step')} />
          )}
          {staleCancellation ? (
            <LeanProblem
              message={t('This task changed. Refresh to see who has it and what was recorded.')}
            />
          ) : (
            <p className={moving ? 'lean-note' : 'lean-caution'}>
              {moving
                ? t(
                    'Only this date moves. The new employee starts a fresh check. Saved history stays with the task.',
                  )
                : stop
                  ? t(
                      'Cancel unstarted checks from {date} through the end of this series. Missed work and saved results stay on file.',
                    ).replace('{date}', formatDate(item.due_on))
                  : t('Cancel the check due {date}. This keeps the reason on file.').replace(
                      '{date}',
                      formatDate(item.due_on),
                    )}
            </p>
          )}
          <label>
            {t('Why are you changing it?')}
            <textarea
              maxLength={1200}
              value={change.reason}
              onChange={(e) => setChange({ ...change, reason: e.target.value })}
            />
          </label>
          <LeanProblem message={task.error} />
          <div className="lean-actions">
            <button
              type="button"
              disabled={!valid}
              onClick={() =>
                void task.run(
                  (signal) => tasks.change(owner, change, signal, discard),
                  () => {
                    discard();
                    saved(
                      moving
                        ? t('Check handed off.')
                        : stop
                          ? t('Remaining unstarted dates cancelled.')
                          : t('Check cancelled.'),
                    );
                  },
                )
              }
            >
              {action}
            </button>
          </div>
        </fieldset>
      )}
    </details>
  );
}

export default function TaskView({ owner, detail, saved }: Props) {
  const t = useUiText();
  const { item } = detail;
  const [preview, show] = useState(false);
  const task = useLeanTask();
  if (!owner.procedures || !owner.valid())
    return <LeanProblem message={t('Reopen Track tasks and check your access.')} />;
  const mine = item.worker.sid === owner.context.actor_sid;
  const earlier = item.revision !== item.current;
  const closed = item.status === 'done' || item.status === 'cancelled';
  const mayPrint = mayPrintCard(owner, detail);
  const custom = !!detail.cards || detail.reader_print !== true;
  const blocked = item.operation_held || item.status === 'held';
  const canWork = mine && item.worker_enabled && !blocked;
  const running = canWork && item.status === 'started';
  const canStart = canWork && (item.status === 'due' || item.status === 'recheck');
  const quickLanguage =
    canWork &&
    item.status === 'due' &&
    item.today &&
    !item.missed &&
    !earlier &&
    !item.was_started &&
    item.failed_count === 0 &&
    Date.parse(detail.now) <= Date.parse(item.due_at)
      ? item.quick_language
      : undefined;
  const schedule = item.schedule;
  if (preview && mayPrint)
    return <TaskCards owner={owner} detail={detail} close={() => show(false)} />;
  return (
    <>
      <section className="lean-panel lean-stack task-intro">
        <div className="lean-line">
          <h2>{item.title}</h2>
          <strong
            className={
              item.status === 'done' ? 'lean-good' : item.missed || blocked ? 'lean-alert' : ''
            }
          >
            {t(stateLabel(item))}
            {item.missed &&
              !closed &&
              stateLabel(item) !== 'Missed' &&
              ' ' + t('· Missed deadline')}
          </strong>
        </div>
        <div className="task-facts">
          <div>
            <small>{t('Employee · Station')}</small>
            <p>
              <b>{item.worker.name}</b> · {item.station}
            </p>
          </div>
          <div>
            <small>
              {t('Due ·')} {cadence(schedule, t)}
            </small>
            <p>
              <b>{dueLabel(item)}</b>
            </p>
          </div>
          <div>
            <small>{t('Procedure')}</small>
            <p>
              {item.procedure_id} {t('· Revision')} {item.revision}
            </p>
          </div>
          <div>
            <small>
              {item.job === 'AUDIT-' + item.task_id ? t('Station audit') : t('Job')}{' '}
              {t('· Operation')}
            </small>
            <p>
              {item.job} · {operationText(item.operation, item.operation_id)}
              {item.serial && ' · ' + t('Serial') + ' ' + item.serial}
            </p>
          </div>
        </div>
        {item.instruction && (
          <p className="task-note">
            <b>{item.instruction}</b>
          </p>
        )}
        <small>
          {item.task_id} · {schedule.zone}
          {schedule.through &&
            ' · ' +
              formatDate(schedule.first_on) +
              ' ' +
              t('through') +
              ' ' +
              formatDate(schedule.through)}
        </small>
        {earlier && (
          <p className="lean-caution">
            {t('Revision')} {item.current}{' '}
            {t('is now current. This check is assigned to approved revision')} {item.revision}.{' '}
            {closed
              ? t('The saved record stays with that revision.')
              : t('Confirm the assigned revision with your supervisor before you start.')}
          </p>
        )}
        {!item.worker_enabled && !closed && (
          <p className="lean-caution">
            {owner.supervise
              ? t(
                  'This employee lost access or the linked step. Hand off this check or restore their assignment.',
                )
              : t('Your access or linked step changed. Ask your supervisor about this check.')}
          </p>
        )}
        {blocked && !closed && (
          <p className="lean-caution" role="alert">
            <AlertTriangle size={16} aria-hidden />{' '}
            {custom ? t('Keep the pending side out.') : t('Keep the card red.')}{' '}
            {item.status === 'held'
              ? owner.supervise
                ? t(
                    'Review the failed results below. Record the fix before the employee checks again.',
                  )
                : t('Stop and contact your supervisor. Refresh after they resolve the hold.')
              : t(
                  'Another check has this operation on hold. Ask a supervisor to open {id} in Procedures and review Activity and holds.',
                ).replace('{id}', () => item.procedure_id)}
          </p>
        )}
        {item.status === 'planned' && !item.operation_held && (
          <p className="lean-note">
            {t('Start on')} {formatDate(item.due_on)} {t('in')} {schedule.zone}.
            {mayPrint && ' ' + t('Until then, you can print the card.')}
          </p>
        )}
        {item.status === 'recheck' && !item.operation_held && (
          <p className="lean-caution">
            {t('The hold is resolved. Keep')}{' '}
            {custom ? t('the pending side out') : t('the card red')} {t('until this check passes.')}
          </p>
        )}
        {item.status === 'done' && (
          <p className="lean-confirm">
            {t('The saved check passed. Show')} {custom ? t('the passed side') : t('green')}{' '}
            {t('for this date only.')}
          </p>
        )}
        {item.status === 'cancelled' && (
          <p className="lean-caution">
            {t('This check was cancelled. See the reason in task history.')}
          </p>
        )}
        {!mine && item.worker_enabled && !closed && (
          <small>
            {t('Only')} {item.worker.name} {t('can start and submit this check.')}
          </small>
        )}
        <LeanProblem message={task.error} />
        <div className="lean-actions">
          {quickLanguage && (
            <button
              type="button"
              className="lean-primary"
              disabled={task.busy}
              onClick={() =>
                void task.run(
                  (signal) =>
                    tasks.submit(
                      owner,
                      {
                        ...taskRun(item),
                        language: quickLanguage,
                        serial: item.serial,
                        quick_complete: true,
                        performed: true,
                        answers: [],
                        note: null,
                        photo: null,
                      },
                      signal,
                    ),
                  () => saved(t('Recorded')),
                )
              }
            >
              <Check size={16} />
              {t('I completed this task')}
            </button>
          )}
          {canStart && (
            <button
              type="button"
              className={quickLanguage ? undefined : 'lean-primary'}
              disabled={task.busy}
              onClick={() =>
                void task.run(
                  (signal) => tasks.start(owner, taskRun(item), signal),
                  () => saved(''),
                )
              }
            >
              <Play size={16} />
              {task.busy && !quickLanguage
                ? t('Starting…')
                : item.status === 'recheck'
                  ? t('Start recheck')
                  : t('Start check')}
            </button>
          )}
          {mayPrint && (
            <button type="button" onClick={() => show(true)} disabled={task.busy}>
              <Printer size={16} /> {t('Print Kamishibai card')}
            </button>
          )}
        </div>
      </section>
      {running && <TaskRun key={item.event} owner={owner} item={item} saved={saved} />}
      <TaskHistory owner={owner} item={item} next={detail.next_offset} saved={saved} />
      {owner.supervise && !closed && item.status !== 'held' && (
        <Manage owner={owner} detail={detail} saved={saved} />
      )}
    </>
  );
}
