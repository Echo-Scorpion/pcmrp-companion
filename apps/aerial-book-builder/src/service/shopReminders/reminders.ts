import type { SkillsAssignment } from '../skillsClient';
import { pending, byUrgency } from '../skillsTools';
import type { TaskItem } from '../tasks/taskClient';
import { formatDate, stateLabel } from '../tasks/taskDisplay';

export function checkStatus(item: TaskItem) {
  const label = stateLabel(item);
  if (!item.missed || item.status === 'done' || item.status === 'cancelled') return label;
  if (label === 'Missed') return item.was_started ? 'Missed · Unfinished' : 'Missed · Not started';
  return 'Overdue · ' + label;
}

export function learningList(rows: SkillsAssignment[]) {
  return rows.filter(pending).sort(byUrgency);
}

export function learningDue(row: SkillsAssignment, today: string) {
  if (!row.due_on) return 'No due date';
  return row.due_on === today ? 'Due today' : 'Due ' + formatDate(row.due_on);
}

export function nextCheck(open: boolean, pinned: boolean) {
  return open ? 60_000 : pinned ? 300_000 : null;
}
