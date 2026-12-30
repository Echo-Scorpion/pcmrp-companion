import { useUiText } from '../interfaceLanguage';
import type { Recovery } from '../leanCommands';
import { operationText } from '../procedureWork';
import type { Assignment, TaskChange, TaskKey } from './taskClient';
import { cadence } from './taskDisplay';

export function SubmittedTask({ command }: Pick<Recovery, 'command'>) {
  const t = useUiText();
  const { kind, body } = command;
  if (kind === 'task-assign') {
    const task: Assignment = JSON.parse(body);
    const { schedule } = task;
    return (
      <>
        <h3>
          {t('Assign task ·')} {task.procedure_id} {t('· Revision')} {task.revision}
        </h3>
        <p>
          {task.station} {t('· Employee ID')} {task.worker_sid}
        </p>
        <p>
          {cadence(schedule, t)} · {schedule.first_on}
          {schedule.through && ' ' + t('through') + ' ' + schedule.through} · {schedule.due_time}{' '}
          {schedule.zone}
        </p>
        {task.job && (
          <p>
            {t('Job')} {task.job} · {operationText(task.operation, task.operation_id)}
          </p>
        )}
        {task.serial && (
          <p>
            {t('Serial or batch ·')} {task.serial}
          </p>
        )}
        {task.instruction && <p>{task.instruction}</p>}
      </>
    );
  }
  if (kind === 'task-change') {
    const task: TaskChange = JSON.parse(body);
    return (
      <>
        <h3>
          {task.action === 'stop'
            ? t('Stop remaining dates')
            : task.action === 'move'
              ? t('Hand off this date')
              : t('Cancel this date')}{' '}
          · {task.task_id} · {task.due_on}
        </h3>
        {task.worker_sid && (
          <p>
            {t('Employee ID ·')} {task.worker_sid}
          </p>
        )}
        <p>{task.reason}</p>
      </>
    );
  }
  const task: TaskKey & {
    revision: string;
    language?: string;
    serial?: string;
    answers?: { step: number; value: string }[];
    photo?: { alt: string };
    note?: string;
  } = JSON.parse(body);
  return (
    <>
      <h3>
        {kind === 'task-start' ? t('Start task') : t('Record task checks')} · {task.task_id} ·{' '}
        {task.due_on}
      </h3>
      <p>
        {t('Revision')} {task.revision}
        {task.language && ' · ' + task.language}
      </p>
      {task.serial && (
        <p>
          {t('Serial or batch ·')} {task.serial}
        </p>
      )}
      {task.answers?.map((answer) => (
        <p key={answer.step}>
          {t('Step')} {answer.step} · {answer.value}
        </p>
      ))}
      {task.note && <p>{task.note}</p>}
      {task.photo && (
        <p>
          {t('Photo ·')} {task.photo.alt}
        </p>
      )}
    </>
  );
}
