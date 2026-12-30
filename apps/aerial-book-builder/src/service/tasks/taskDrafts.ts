import type { DraftBook } from '../leanDrafts';
import { draftKey } from '../leanDrafts';
import type { Recovery } from '../leanCommands';
import type { Assignment, TaskKey } from './taskClient';

export function showAssignedTask(
  book: DraftBook | null,
  result: Extract<Recovery, { status: 'verified' }>,
) {
  if (!book) return;
  const { command, receipt } = result;
  const { schedule }: Assignment = JSON.parse(command.body);
  const key: TaskKey = { task_id: receipt.reference, due_on: schedule.first_on };
  book.values.set(draftKey(command.scope, ['task-filters']), { view: 'all', task_id: key.task_id });
  book.values.set(draftKey(command.scope, ['task-page']), { page: 'detail', key });
}
