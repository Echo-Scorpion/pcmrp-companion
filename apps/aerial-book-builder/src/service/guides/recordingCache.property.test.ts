import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../../scripts/companion-guides.mjs', import.meta.url));
const folders = new Set<string>();
function removeExamples() {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
  folders.clear();
}
// A failing assertion must also retire its fixture on a busy Windows disk.
afterEach(removeExamples, 60000);

// Run only the packaging decision. The two sibling checkouts share the same inert
// command stubs. No recorder, company files or real build directories are used.
function example(checkReads = false, sizes?: Record<string, number>) {
  const root = mkdtempSync(join(tmpdir(), 'companion-guide-test-'));
  folders.add(root);
  const file = (name: string, contents: string | Uint8Array = '') => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
    return path;
  };
  const preload = checkReads ? ['--require', file('check-reads.cjs', mediaGuard)] : [];
  if (sizes) {
    // Only report different file lengths for this checkout's two media files.
    const sizesStub = `
      const fs = require('node:fs');
      const path = require('node:path');
      const sizes = ${JSON.stringify(sizes)};
      const original = fs.statSync;
      fs.statSync = (file, ...args) => {
        const result = original(file, ...args);
        if (typeof file === 'string' && path.dirname(path.resolve(file)) === path.resolve('dist/companion-guides')) {
          result.size = sizes[path.basename(file)] ?? result.size;
        }
        return result;
      };
      require('node:module').syncBuiltinESMExports();
    `;
    preload.push('--require', file('check-sizes.cjs', sizesStub));
  }
  file(
    'node_modules/@playwright/test/cli.js',
    `
    const fs = require('node:fs');
    fs.appendFileSync('runs', 'R');
    fs.mkdirSync('dist/companion-guides', {recursive:true});
    for (const name of JSON.parse(process.env.EXAMPLE_MEDIA)) {
      const output = 'dist/companion-guides/' + name;
      fs.copyFileSync('../input/' + name, output);
      fs.utimesSync(output, 1700000000, 1700000000);
    }
  `,
  );
  file('node_modules/vite/package.json', '{}');
  file(
    'node_modules/vite/bin/vite.js',
    `
    const fs = require('node:fs');
    if (process.argv.includes('vite.capture.config.ts')) {
      fs.appendFileSync('runs', 'C');
      const out = process.argv[process.argv.indexOf('--outDir')+1];
      if (!out.endsWith('guide-capture-web')) throw Error('Expected private guide output');
      fs.mkdirSync(out, {recursive:true});
      fs.writeFileSync(out+'/index.html','tablet');
    } else {
      fs.appendFileSync('runs', 'B');
      fs.rmSync('dist/companion-guides',{recursive:true,force:true});
      fs.mkdirSync('dist', {recursive:true});
      fs.writeFileSync('dist/index.html','stub');
    }
  `,
  );
  for (const name of ['one', 'two']) {
    for (const entry of [
      'index.html',
      'package.json',
      'package-lock.json',
      'playwright.guides.config.ts',
      'vite.config.ts',
      'vite.capture.config.ts',
      'scripts/capture-vocabulary.mjs',
      'scripts/compact-catalog.mjs',
      'scripts/interface-catalog.mjs',
      'capture/index.html',
      'src/example',
      'public/example',
      'tests/fixtures/example',
      'tests/e2e/example',
      'dist/index.html',
      'src-tauri/tauri.companion.conf.json',
    ])
      file(name + '/' + entry, '{}');
    copyFileSync(script, file(name + '/scripts/companion-guides.mjs'));
  }
  const run = (
    name: string,
    mode: 'dev' | 'release',
    entries: Record<string, string | Uint8Array>,
  ) => {
    // Only names cross the Windows environment block. Binary examples stay in this fixture.
    for (const [path, bytes] of Object.entries(entries)) file('input/' + path, bytes);
    const command = join(root, name, 'scripts', 'companion-guides.mjs');
    const result = spawnSync(process.execPath, [...preload, command, mode], {
      cwd: root,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 20000,
      env: {
        ...process.env,
        COMPANION_GUIDE_VERSION: '0.0.1',
        EXAMPLE_MEDIA: JSON.stringify(Object.keys(entries)),
      },
    });
    if (result.error) throw result.error;
    const stamp = join(root, name, 'tmp', 'companion-guides.json');
    return {
      code: result.status,
      error: result.stderr,
      stamp: existsSync(stamp),
      runs: readFileSync(join(root, name, 'runs'), 'utf8'),
    };
  };
  return Object.assign(run, {
    checkout: join(root, 'one'),
    editTablet: () => file('one/capture/index.html', 'updated'),
  });
}

const lesson = { 'check-1.jpg': 'poster', 'check-1.webm': 'movie' };

it('counts covers and videos together and warns above the offline release budget', () => {
  // Simulate the original 208-pair totals without allocating hundreds of MiB.
  const limit = 400 * 1024 * 1024;
  const covers = 45_128_395;
  for (const total of [limit - 1, limit, limit + 1, 454_676_314]) {
    const run = example(false, { 'check-1.jpg': covers, 'check-1.webm': total - covers });
    const result = run('one', 'release', lesson);
    expect(result, result.error).toMatchObject({ code: 0, stamp: true });
    expect(result.error.includes('Offline tutorial size')).toBe(total > limit);
    if (total > limit) expect(result.error).toContain(String(total));
    removeExamples();
  }
}, 90000);

it('records the current tablet on a clean build and refreshes when only its screen changes', () => {
  const run = example();
  expect(run('two', 'release', lesson)).toMatchObject({ code: 0, stamp: true, runs: 'CR' });
  expect(run('one', 'dev', lesson)).toMatchObject({ code: 0, runs: 'BCR' });
  run.editTablet();
  expect(run('one', 'dev', lesson)).toMatchObject({ code: 0, runs: 'BCRBCR' });
}, 90000);

it('shares dependencies without reusing a sibling tutorial stamp or trusting it for release', () => {
  const run = example();
  for (const name of ['one', 'two']) {
    const first = run(name, 'dev', lesson);
    expect(first, first.error).toMatchObject({ code: 0, stamp: true, runs: 'BCR' });
    expect(run(name, 'dev', lesson)).toMatchObject({ code: 0, runs: 'BCR' });
    expect(run(name, 'release', lesson)).toMatchObject({ code: 1, runs: 'BCR' });
  }
}, 90000);

it('refuses to certify a missing, empty or unrelated tutorial movie and cover pair', () => {
  for (const entries of [
    { 'later.jpg': 'other poster' },
    { 'later.webm': 'other video' },
    { 'later.jpg': 'other poster', 'different.webm': 'other video' },
    { 'later.jpg': '', 'later.webm': 'other video' },
    { 'later.jpg': 'other poster', 'later.webm': '' },
  ] as Record<string, string>[]) {
    const run = example();
    const bad = run('one', 'release', { ...lesson, ...entries });
    expect(bad, JSON.stringify(entries)).toMatchObject({ code: 1, stamp: false, runs: 'CR' });
    expect(bad.error).toMatch(/incomplete|empty/i);
    // Do not leave five temporary checkouts for one teardown hook.
    removeExamples();
  }
}, 90000);

const block = 256 * 1024;
function mediaSamples() {
  return {
    'z.webm': Buffer.alloc(2 * block + 17, Buffer.from([0, 255, 128, 19, 37])),
    'z.jpg': Buffer.alloc(block + 3, 0xa5),
    'a.webm': Buffer.from([0, 128, 255]),
    'a.jpg': Buffer.from([7]),
  };
}

it('preserves the sorted media digest and detects a same-size edit with a restored time', () => {
  const run = example();
  const media = mediaSamples();
  const expected = createHash('sha256');
  for (const name of ['a.jpg', 'a.webm', 'z.jpg', 'z.webm'] as const) {
    expected.update(join('dist', 'companion-guides', name) + '\0');
    expected.update(media[name]);
  }
  const first = run('one', 'dev', media);
  expect(first, first.error).toMatchObject({ code: 0, runs: 'BCR' });
  const stamp = join(run.checkout, 'tmp', 'companion-guides.json');
  expect(JSON.parse(readFileSync(stamp, 'utf8')).media).toBe(expected.digest('hex'));
  expect(run('one', 'dev', media)).toMatchObject({ code: 0, runs: 'BCR' });

  const movie = join(run.checkout, 'dist', 'companion-guides', 'z.webm');
  const before = statSync(movie);
  const edited = Buffer.from(media['z.webm']);
  edited[edited.length - 1] = 42;
  writeFileSync(movie, edited);
  utimesSync(movie, before.atime, before.mtime);
  expect(statSync(movie)).toMatchObject({ size: before.size, mtimeMs: before.mtimeMs });
  expect(run('one', 'dev', media)).toMatchObject({ code: 0, runs: 'BCRBCR' });
  expect(readFileSync(movie).equals(media['z.webm'])).toBe(true);
}, 90000);

// Instrument only the copied script's process, leaving the CLI stubs and Vitest untouched.
const mediaGuard = `
  const fs = require('node:fs');
  const { basename, dirname, resolve } = require('node:path');
  const { openSync, closeSync, readSync, readFileSync } = fs;
  const media = file => typeof file === 'string' &&
    dirname(resolve(file)) === resolve('dist/companion-guides');
  const handles = new Map();
  const unseen = new Set(JSON.parse(process.env.EXAMPLE_MEDIA));
  fs.openSync = (file, ...args) => {
    const fd = openSync(file, ...args);
    if (media(file)) handles.set(fd, basename(file));
    return fd;
  };
  fs.closeSync = fd => {
    handles.delete(fd);
    return closeSync(fd);
  };
  fs.readFileSync = (file, ...args) => {
    if (media(file) || handles.has(file)) throw Error('Whole tutorial file read');
    return readFileSync(file, ...args);
  };
  fs.readSync = (fd, buffer, ...args) => {
    if (handles.has(fd) && buffer.byteLength > ${block}) throw Error('Oversized tutorial buffer');
    const bytes = readSync(fd, buffer, ...args);
    if (bytes && handles.has(fd)) unseen.delete(handles.get(fd));
    return bytes;
  };
  process.once('beforeExit', code => {
    if (!code && unseen.size) throw Error('Expected a bounded read of every tutorial file');
  });
  require('node:module').syncBuiltinESMExports();
`;

it('hashes new recordings and confirms a cache hit without whole-file media reads', () => {
  const run = example(true);
  const media = mediaSamples();
  const capture = run('one', 'release', media);
  expect(capture, capture.error).toMatchObject({ code: 0, stamp: true, runs: 'CR' });
  const reuse = run('one', 'dev', media);
  expect(reuse, reuse.error).toMatchObject({ code: 0, runs: 'CR' });
}, 90000);
