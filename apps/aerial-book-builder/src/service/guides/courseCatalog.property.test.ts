import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { courses } from './courses';
import { recording, recordingIds, timecode } from './recordings';

const courseNotes = readFileSync(
  new URL('../../../../../docs/analysis/2026-12-25-courses.md', import.meta.url),
  'utf8',
);
const rows = courseNotes.split(/\r?\n/).filter((line) => line.startsWith('| `course-'));
function totals(ids: readonly string[]) {
  const films = ids.map((id) => recording(id)!);
  const seconds = films.reduce((n, film) => n + film.duration, 0);
  const cues = films.reduce((n, film) => n + film.chapters.length, 0);
  return {
    time:
      Math.floor(seconds / 3600) +
      ' hours ' +
      Math.floor((seconds % 3600) / 60) +
      ' minutes ' +
      (seconds % 60) +
      ' seconds',
    cues: cues.toLocaleString('en-US'),
  };
}

it('keeps every full lesson, caption count and duration consistent with the published course list', () => {
  const listed = rows.map((line) => line.split(' | ').slice(0, 3));
  const actual = courses.map(({ id }) => {
    const film = recording(id)!;
    return ['| `' + id + '`', timecode(film.duration), String(film.chapters.length)];
  });
  expect(listed).toEqual(actual);
  const jobs = totals(courses.map(({ id }) => id));
  const all = totals(recordingIds);
  const chapters = courses.reduce((n, c) => n + c.course.chapters.length, 0);
  expect(courseNotes).toContain(
    recordingIds.length - courses.length + ' short guides and ' + courses.length + ' complete jobs',
  );
  expect(courseNotes).toContain(chapters + ' chapters and ' + jobs.cues + ' cues in ' + jobs.time);
  expect(courseNotes).toContain(
    recordingIds.length + ' recordings have ' + all.cues + ' captions and run for ' + all.time,
  );
});
