import { lstatSync } from 'node:fs';
import { join } from 'node:path';

const course = /^course-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function courseSelection(argv) {
  // Only the two exact forms used for detached playback. Other filters may
  // select a mixture of recording, rehearsal, playback or unrelated cases.
  const filters = argv.filter((arg) => arg.startsWith('--grep='));
  if (filters.length !== 1) return;
  const grep = filters[0].slice('--grep='.length);
  if (grep === '@course-media') return '*';
  const suffix = ' @record-guide @course-media';
  if (!grep.endsWith(suffix)) return;
  const id = grep.slice(0, -suffix.length);
  if (course.test(id)) return id;
}

const lesson = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function lessonSelection(argv, env = {}) {
  const filters = argv.filter((arg) => arg.startsWith('--grep='));
  if (
    !filters.some((arg) => arg.includes('@lesson-media') || arg.startsWith('--grep=Check lesson '))
  )
    return;
  const selected = /^--grep=Check lesson ([a-z0-9]+(?:-[a-z0-9]+)*) @lesson-media$/.exec(
    filters[0],
  );
  if (env.COMPANION_GUIDE_CAPTURE === '1' || env.COMPANION_GUIDE_REHEARSE === '1') {
    throw Error('Check lessons separately from recording or rehearsal.');
  }
  if (
    filters.length !== 1 ||
    argv.some((arg) => /^(?:-g|--grep(?:-invert)?)(?:$|=)/.test(arg) && arg !== filters[0]) ||
    !selected ||
    selected[0] !== filters[0]
  ) {
    throw Error('Use one exact filter "Check lesson <id> @lesson-media".');
  }
  return selected[1];
}

function missingMedia(output, required) {
  const directory = join(output, 'companion-guides');
  const ready = lstatSync(directory, { throwIfNoEntry: false })?.isDirectory();
  return required.filter(
    (id) =>
      !ready ||
      !['.jpg', '.webm'].every((ext) => {
        const file = lstatSync(join(directory, id + ext), { throwIfNoEntry: false });
        return file?.isFile() && file.size > 0;
      }),
  );
}

export function checkLessonMedia(output, ids, selection) {
  if (
    !ids.length ||
    new Set(ids).size !== ids.length ||
    !ids.every((id) => typeof id === 'string' && lesson.test(id))
  ) {
    throw Error('Invalid lesson catalog for detached playback.');
  }
  if (!ids.includes(selection)) throw Error('Unknown lesson ' + selection);
  if (missingMedia(output, [selection]).length) {
    throw Error('Missing poster or video. Record ' + selection + ' first.');
  }
}

export function checkCourseMedia(output, courses, selection) {
  if (
    !courses.length ||
    new Set(courses).size !== courses.length ||
    !courses.every((id) => typeof id === 'string' && course.test(id))
  ) {
    throw Error('Invalid course catalog for detached playback.');
  }
  if (selection !== '*' && !courses.includes(selection)) throw Error('Unknown course ' + selection);
  const required = selection === '*' ? courses : [selection];
  const missing = missingMedia(output, required);
  if (missing.length) {
    throw Error(
      'Missing detached posters or videos for ' +
        missing.join(', ') +
        '. ' +
        'Run recording with the "Record course-" filter first, or check a recorded lesson with ' +
        '"course-<name> @record-guide @course-media".',
    );
  }
}
