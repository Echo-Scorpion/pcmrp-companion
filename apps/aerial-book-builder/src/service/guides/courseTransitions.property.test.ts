import { expect, it } from 'vitest';
import { bookCourse } from './bookCourse';
import { buyingCourse } from './buyingCourse';
import { kanbanCourse } from './kanbanCourse';
import { linkedLibraryCourse } from './linkedLibraryCourse';
import { procedureCourse } from './procedureCourse';
import { revisionCourse } from './revisionCourse';
import { stationAuthorCourse } from './stationAuthorCourse';
import { trainingCourse } from './trainingCourse';

// Some controls are only visible after a dialog closes or a different view is selected.
// These paths use the actions demonstrated on the filmed fixtures, in the same order.
it('includes the transitions required to reach the next control in the written courses', () => {
  const transitions = [
    [
      buyingCourse,
      'Compare loose pieces with packs of five',
      ['North Supply', 'COMP', 'Create draft PO'],
    ],
    [bookCourse, 'Check the checklist and the audit sheet', ['Return to checklist', 'Close']],
    [kanbanCourse, 'Request 20 clips when B3 runs out', ['Back', 'KB/PAIR-7/1', 'Open card']],
    [
      procedureCourse,
      'Measure the same clip again',
      ['Check again', 'Open check', 'Start recheck'],
    ],
    [
      linkedLibraryCourse,
      'Remove only the shortcut',
      ['SharePoint', 'Second shift', 'Up one folder', 'Remove link'],
    ],
    [stationAuthorCourse, 'Import the useful sentence', ['Review 1 step', 'Add 1 step to draft']],
    [
      stationAuthorCourse,
      'Borrow only reviewed words',
      ['Reuse approved translations', 'Add selected text to draft'],
    ],
    [
      revisionCourse,
      'Prepare a replacement without issuing it',
      ['Track a paper copy', 'Print settings', 'Back to steps'],
    ],
    [
      trainingCourse,
      'Reopen both quiz attempts',
      [
        'View assignments',
        'Show',
        'Current and complete',
        'Course records',
        'View evidence',
        'Back',
        'Course records',
        'Matrix',
      ],
    ],
  ] as const;

  for (const [{ guide }, title, actions] of transitions) {
    const detail = guide.steps.find(([name]) => name === title)?.[1];
    expect(detail, title).toBeDefined();
    let remaining = detail ?? '';
    for (const name of actions) {
      const action = `**${name}**`;
      const at = remaining.indexOf(action);
      expect.soft(at, `${title} needs ${name}`).toBeGreaterThanOrEqual(0);
      if (at < 0) break;
      remaining = remaining.slice(at + action.length);
    }
  }
});

it('keeps observers in the impact review and returns the trainer to the course record', () => {
  const chapters = Object.fromEntries(revisionCourse.guide.steps);
  const checks = chapters['Separate a missed check from a started one'];
  const skills = chapters['Count skill targets and unfinished lessons'];
  expect.soft(checks).toMatch(/Open check.*stay in/i);
  expect.soft(skills).toMatch(/Review assignment.*stay in/i);
  expect.soft(revisionCourse.cues.join(' ')).not.toMatch(/Use Review assignment|Choose Open check/);
  expect.soft(trainingCourse.cues.join(' ')).toMatch(/Back to return to Course records/);
});
