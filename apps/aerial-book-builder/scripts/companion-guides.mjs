// Generate offline walkthroughs from the same production UI that Tauri ships.
// This script is a build dependency only. Operators need no browser tooling.
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const mode = process.argv[2];
const config = 'src-tauri/tauri.companion.conf.json';
const version =
  process.env.COMPANION_GUIDE_VERSION || JSON.parse(readFileSync(config, 'utf8')).version;
const assets = 'dist/companion-guides';
// Worktrees can share dependencies. A recording stamp belongs to this checkout.
const cache = 'tmp/companion-guides.json';
const mimePattern = /^[a-z0-9-]+\.(jpg|webm)$/;

function fingerprint(files) {
  const hash = createHash('sha256');
  // Reuse one buffer even when checking every full-length walkthrough. Hash
  // the same filename, separator and exact file bytes as the original stamp.
  const chunk = Buffer.allocUnsafe(256 * 1024);
  for (const file of files.sort()) {
    hash.update(file).update('\0');
    const fd = openSync(file, 'r');
    try {
      for (;;) {
        const count = readSync(fd, chunk, 0, chunk.length, null);
        if (!count) break;
        hash.update(chunk.subarray(0, count));
      }
    } finally {
      closeSync(fd);
    }
  }
  return hash.digest('hex');
}

function sourceStamp() {
  const files = [
    'package.json',
    'package-lock.json',
    'vite.config.ts',
    'vite.capture.config.ts',
    'scripts/capture-vocabulary.mjs',
    'scripts/compact-catalog.mjs',
    'scripts/interface-catalog.mjs',
    'index.html',
    'playwright.guides.config.ts',
    'scripts/companion-guides.mjs',
    config,
  ];
  for (const folder of ['src', 'capture', 'public', 'tests/e2e', 'tests/fixtures']) {
    for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
      if (entry.isFile()) files.push(join(entry.parentPath, entry.name));
    }
  }
  return version + '/' + fingerprint(files);
}

function mediaStamp() {
  const files = readdirSync(assets, { withFileTypes: true });
  if (!files.length || files.some((item) => !item.isFile() || !mimePattern.test(item.name))) {
    throw new Error('Unexpected or empty Companion tutorial output.');
  }
  const names = new Set(files.map((item) => item.name));
  let bytes = 0;
  for (const name of names) {
    const size = statSync(join(assets, name)).size;
    const id = name.slice(0, name.lastIndexOf('.'));
    if (!names.has(id + '.jpg') || !names.has(id + '.webm') || size === 0) {
      throw new Error(
        'Incomplete or empty Companion tutorial ' +
          id +
          '. Record the lesson again before packaging.',
      );
    }
    bytes += size;
  }
  // Warn before compiling. The signed installer check decides whether all
  // components together fit the 1 GiB updater limit after compression.
  if (mode === 'release' && bytes > 400 * 1024 * 1024) {
    console.warn(
      'Offline tutorial size is ' + bytes + ' bytes. Check delivery size before publishing.',
    );
  }
  return fingerprint(Array.from(names, (name) => join(assets, name)));
}

function readyForDevelopment(source) {
  try {
    const saved = JSON.parse(readFileSync(cache, 'utf8'));
    return saved.source === source && saved.media === mediaStamp();
  } catch {
    return false;
  }
}

function run(file, args) {
  const task = spawnSync(process.execPath, [file, ...args], {
    windowsHide: true,
    stdio: 'inherit',
    env: {
      ...process.env,
      COMPANION_GUIDE_CAPTURE: '1',
      COMPANION_GUIDE_REHEARSE: '0',
      COMPANION_GUIDE_TABLET: '1',
      COMPANION_GUIDE_VERSION: version,
    },
  });
  if (task.error) throw task.error;
  if (task.status !== 0)
    throw new Error(
      'Companion tutorial generation failed. Install the locked dependencies and Playwright Chromium on this build computer, then check the failing lesson above.',
    );
}

if (!['release', 'dev', 'record'].includes(mode))
  throw new Error('Use npm run guides:record, build:companion or dev:companion.');
const source = sourceStamp();
// Never trust a local cache for a signed release. The release path first runs
// the regular type check and Vite build, which clears the previous output.
if (mode !== 'dev' || !readyForDevelopment(source)) {
  if (mode !== 'release')
    run(join(dirname(require.resolve('vite/package.json')), 'bin/vite.js'), ['build']);
  if (!existsSync('dist/index.html') || existsSync(assets)) {
    throw new Error(
      'Expected a fresh Vite build without previous recordings. Run npm run build:companion.',
    );
  }
  // The supervisor walkthrough moves to a tablet. Record this checkout's copy
  // without touching the separate output used for deploying Capture.
  run(join(dirname(require.resolve('vite/package.json')), 'bin/vite.js'), [
    'build',
    '--config',
    'vite.capture.config.ts',
    '--outDir',
    join(process.cwd(), 'tmp/guide-capture-web'),
    '--emptyOutDir',
  ]);
  run(require.resolve('@playwright/test/cli'), [
    'test',
    '--config',
    'playwright.guides.config.ts',
    '--workers=1',
  ]);
  if (source !== sourceStamp())
    throw new Error('Frontend inputs changed during recording. Run the build again.');
  mkdirSync(dirname(cache), { recursive: true });
  writeFileSync(cache, JSON.stringify({ source, media: mediaStamp() }));
}
