import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import {
  checkCourseMedia,
  checkLessonMedia,
  courseSelection,
  lessonSelection,
} from '../../scripts/quality/course-media.mjs';
import guides from './playwright.guides.config';

// Fail before paying for a browser and the per-lesson timeouts.
// Success here still requires every playback assertion in the selected tests.
const oneLesson = lessonSelection(process.argv, process.env);
if (oneLesson) {
  const { recordingIds } = await import('./src/service/guides/recordings');
  checkLessonMedia(
    fileURLToPath(new URL('../../tmp/skills-web/', import.meta.url)),
    recordingIds,
    oneLesson,
  );
  if (!process.env.COMPANION_DETACHED_RESULTS) throw Error('Use --results with a single lesson.');
  process.env.COMPANION_DETACHED_LESSON = oneLesson;
}
const requested = courseSelection(process.argv);
if (requested) {
  const { courses } = await import('./src/service/guides/courses');
  checkCourseMedia(
    fileURLToPath(new URL('../../tmp/skills-web/', import.meta.url)),
    courses.map(({ id }) => id),
    requested,
  );
}

const server = guides.webServer;
if (!server || Array.isArray(server)) throw Error('Expected one private guide server');

// Use the synthetic service fixtures and the preview built by serial_check.
// The developer's app, saved browser profile and any server already running stay outside this run.
export default defineConfig({
  ...guides,
  testMatch: [
    'service-inventory.spec.ts',
    'pilot-policy.spec.ts',
    'historical-*.spec.ts',
    'production-core.spec.ts',
  ],
  grep: /.*/,
  use: { ...guides.use, actionTimeout: 12_000 },
  webServer: {
    ...server,
    command:
      server.command +
      ' --config ../../scripts/quality/preview.config.mjs --outDir ../../tmp/skills-web',
    reuseExistingServer: false,
  },
  timeout: 120_000,
  expect: { timeout: 14_000 },
  reporter: process.env.COMPANION_DETACHED_RESULTS
    ? [['list'], ['./tests/quality/detached-junit.mjs']]
    : 'list',
  outputDir: '../../tmp/detached-checks',
});
