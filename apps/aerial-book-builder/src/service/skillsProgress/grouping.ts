import type { SkillsAssignment } from '../skillsClient';
import { courseProgress, pending } from '../skillsTools';

export type GroupBy = 'person' | 'course';
export type QueueView = { by: 'list' } | { by: GroupBy; id?: string };

function identity(row: SkillsAssignment, by: GroupBy) {
  return by === 'person' ? row.employee_id : row.course_id;
}

export function inFocus(row: SkillsAssignment, view: QueueView) {
  return view.by === 'list' || !view.id || identity(row, view.by) === view.id;
}

// The signed queue rejects oversized results instead of paging them. Group only the
// authorized and filtered rows. Recorded names can change between assignments.
export function assignmentGroups(rows: SkillsAssignment[], by: GroupBy) {
  const groups = new Map<string, SkillsAssignment[]>();
  for (const row of rows) {
    const id = identity(row, by);
    const entries = groups.get(id);
    if (entries) entries.push(row);
    else groups.set(id, [row]);
  }
  return Array.from(groups, ([id, entries]) => {
    const latest = entries.reduce((picked, row) =>
      Date.parse(row.assigned_at) > Date.parse(picked.assigned_at) ? row : picked,
    );
    const { assigned, items, done, complete } = courseProgress(entries);
    let waiting = 0;
    let locked = 0;
    for (const row of entries) {
      if (!pending(row)) continue;
      waiting += row.waiting;
      locked += row.locked;
    }
    return {
      id,
      name: by === 'person' ? latest.employee : latest.title,
      assignments: assigned,
      completed: complete,
      history: entries.length - assigned,
      done,
      total: items,
      waiting,
      locked,
      open: items - done - waiting - locked,
    };
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
