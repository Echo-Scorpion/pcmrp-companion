import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  checkCourseMedia,
  checkLessonMedia,
  courseSelection,
  lessonSelection,
} from './course-media.mjs';

const courses = ['course-planning', 'course-training', 'course-training-records'];

function preview(t) {
  const output = mkdtempSync(join(tmpdir(), 'companion-lessons-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const media = join(output, 'companion-guides');
  mkdirSync(media);
  function record(name) {
    for (const suffix of ['.jpg', '.webm']) writeFileSync(join(media, name + suffix), name);
  }
  return { output, media, record };
}

test('only exact detached playback selections need recordings', () => {
  assert.equal(courseSelection(['--workers=1', '--grep=@course-media']), '*');
  assert.equal(
    courseSelection(['--grep=course-training @record-guide @course-media']),
    'course-training',
  );
  for (const filter of [
    'Record course-',
    'Rehearse course-',
    'course-training',
    '@record-guide',
    '@course-media|Record',
    'course-.* @record-guide @course-media',
    'course-../other @record-guide @course-media',
  ]) {
    assert.equal(courseSelection(['--grep=' + filter]), undefined);
  }
  assert.equal(courseSelection([]), undefined);
});

test('a narrow check needs only its own poster and video, never a partial name match', (t) => {
  const { output, media, record } = preview(t);
  record('course-training-records');
  checkCourseMedia(output, courses, 'course-training-records');
  assert.throws(() => checkCourseMedia(output, courses, 'course-training'), /course-training\b/);
  assert.throws(() => checkCourseMedia(output, courses, 'course-other'), /unknown/i);
  assert.throws(
    () => checkCourseMedia(output, courses, '*'),
    (error) => {
      assert.match(error.message, /course-planning/);
      assert.match(error.message, /course-training\b/);
      assert.doesNotMatch(error.message, /course-training-records/);
      assert.match(error.message, /Record course-/);
      return true;
    },
  );
  for (const suffix of ['.jpg', '.webm']) {
    record('course-training');
    writeFileSync(join(media, 'course-training' + suffix), '');
    assert.throws(() => checkCourseMedia(output, courses, 'course-training'), /course-training/);
  }
});

test('complete pairs pass and a directory cannot stand in for a video', (t) => {
  const { output, media, record } = preview(t);
  courses.forEach(record);
  checkCourseMedia(output, courses, '*');
  const movie = join(media, 'course-planning.webm');
  renameSync(movie, movie + '.original');
  mkdirSync(movie);
  assert.throws(() => checkCourseMedia(output, courses, '*'), /course-planning/);
});

test('an absent directory or an invalid catalog never counts as ready', (t) => {
  const { output, media } = preview(t);
  renameSync(media, media + '.original');
  assert.throws(() => checkCourseMedia(output, courses, '*'), /Record course-/);
  for (const ids of [[], ['../elsewhere'], [...courses, courses[1]]]) {
    assert.throws(() => checkCourseMedia(output, ids, '*'), /catalog/i);
  }
});

test('one detached lesson requires its own exact command', () => {
  for (const id of ['welcome', 'find-part', 'course-training', 'po-correct']) {
    assert.equal(
      lessonSelection(['--workers=1', '--grep=Check lesson ' + id + ' @lesson-media']),
      id,
    );
  }
  const exact = '--grep=Check lesson find-part @lesson-media';
  for (const args of [
    [exact, exact],
    [exact, '--grep=Record'],
    ['--grep=@lesson-media'],
    ['--grep=Check lesson missing-title'],
    ['--grep=Check lesson welcome @lesson-media|Record'],
    ['--grep=Record|Check lesson welcome @lesson-media'],
    ['--grep=Check lesson ../elsewhere @lesson-media'],
    ['--grep=Check lesson welcome.* @lesson-media'],
    ['--grep=Check lesson welcome @lesson-media\n'],
    ['--grep=Check lesson WELCOME @lesson-media'],
  ]) {
    assert.throws(() => lessonSelection(args), /exact/i, String(args));
  }
  for (const filter of [
    '@course-media',
    'Play every packaged walkthrough',
    'Record welcome @record-guide',
    'Rehearse',
  ]) {
    assert.equal(lessonSelection(['--grep=' + filter]), undefined);
  }
  assert.equal(lessonSelection([]), undefined);
});

test('an individual lesson checks both files and cannot substitute an unrelated course', (t) => {
  const { output, media, record } = preview(t);
  const ids = ['welcome', 'find-part', 'course-training', 'course-training-records'];
  record('welcome');
  record('course-training-records');
  checkLessonMedia(output, ids, 'welcome');
  checkLessonMedia(output, ids, 'course-training-records');
  assert.throws(() => checkLessonMedia(output, ids, 'course-training'), /course-training\b/);
  assert.throws(() => checkLessonMedia(output, ids, 'missing'), /unknown/i);
  assert.throws(() => checkLessonMedia(output, ids, '*'), /unknown/i);
  for (const catalog of [[], [...ids, 'welcome'], ['../outside'], [''], ['bad name']]) {
    assert.throws(() => checkLessonMedia(output, catalog, 'welcome'), /catalog/i);
  }
  for (const suffix of ['.webm', '.jpg']) {
    const file = join(media, 'welcome' + suffix);
    writeFileSync(file, '');
    assert.throws(() => checkLessonMedia(output, ids, 'welcome'), /welcome/);
    record('welcome');
    renameSync(file, file + '.saved');
    assert.throws(() => checkLessonMedia(output, ids, 'welcome'), /welcome/);
    mkdirSync(file);
    assert.throws(() => checkLessonMedia(output, ids, 'welcome'), /welcome/);
    renameSync(file, file + '.empty');
    renameSync(file + '.saved', file);
    checkLessonMedia(output, ids, 'welcome');
  }
  assert.throws(() => checkCourseMedia(output, courses, '*'), /course-planning/);
});

test('a detached lesson cannot run with a rehearsal, capture or extra filter', () => {
  const exact = '--grep=Check lesson learn-help @lesson-media';
  for (const env of [{ COMPANION_GUIDE_CAPTURE: '1' }, { COMPANION_GUIDE_REHEARSE: '1' }]) {
    assert.throws(() => lessonSelection([exact], env), /rehearsal|recording/i);
    assert.equal(lessonSelection(['--grep=@record-guide'], env), undefined);
  }
  assert.equal(lessonSelection([exact], { COMPANION_GUIDE_CAPTURE: '0' }), 'learn-help');
  for (const arg of ['-g', '--grep', '--grep-invert', '--grep-invert=learn-help']) {
    assert.throws(() => lessonSelection([exact, arg, 'another']), /exact/i);
  }
});
