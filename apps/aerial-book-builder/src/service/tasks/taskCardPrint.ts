import { UiFailure } from '../interfaceLanguage/issue';
import type { LeanOwner } from '../leanClient';
import { verifyPrintedCode } from '../procedureFeedback/paper';
import { taskKey, tasks, type TaskDetail } from './taskClient';
import { taskCode } from './taskDisplay';

export function mayPrintCard(owner: LeanOwner, { item, reader_print }: TaskDetail) {
  return (
    owner.procedures &&
    owner.valid() &&
    reader_print === true &&
    item.status !== 'cancelled' &&
    (item.worker_enabled || item.status === 'done')
  );
}

// Ignore history pagination and clock ticks. Bind the preview to what the operator will see.
function printedValues({ item, grid, series_grid, cards }: TaskDetail, series: boolean) {
  return JSON.stringify([
    item.task_id,
    item.due_on,
    item.event,
    item.status,
    item.operation_held,
    item.worker_enabled,
    item.worker.sid,
    item.worker.name,
    item.original_worker.sid,
    item.original_worker.name,
    item.procedure_id,
    item.revision,
    item.current,
    item.title,
    item.station,
    item.job,
    item.operation_id,
    item.operation,
    item.serial,
    item.instruction,
    item.schedule,
    item.due_at,
    cards,
    series ? series_grid : grid,
  ]);
}

export async function verifyTaskCard(
  owner: LeanOwner,
  detail: TaskDetail,
  series: boolean,
  signal: AbortSignal,
) {
  const fresh = await tasks.detail(
    owner,
    { ...taskKey(detail.item), include_photos: false },
    signal,
  );
  if (
    !mayPrintCard(owner, detail) ||
    !mayPrintCard(owner, fresh) ||
    printedValues(fresh, series) !== printedValues(detail, series)
  ) {
    throw new UiFailure('This task or its print access changed. Refresh it before printing.');
  }
  await verifyPrintedCode(taskCode(detail.item, series), series ? detail.series_grid : detail.grid);
}
