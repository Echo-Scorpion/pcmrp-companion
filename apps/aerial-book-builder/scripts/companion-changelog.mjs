// The effective version is the one passed to the signed Windows build and tutorial capture.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { format } from 'prettier';
import { compareDesktopVersions, isDesktopVersion } from '../src/lib/desktopVersion.ts';

const historyFile = 'src/service/changeHistory.json';
const configFile = 'src-tauri/tauri.companion.conf.json';
const configText = readFileSync(configFile, 'utf8');
const config = JSON.parse(configText);
const history = JSON.parse(readFileSync(historyFile, 'utf8'));
const { pending, releases } = history;

const plain = (text) =>
  typeof text === 'string' && text.length > 0 && text.trim() === text && !/[\r\n]/.test(text);
function checkNotes(notes, label) {
  const seen = new Set();
  if (!Array.isArray(notes)) throw new Error('Invalid changelog for ' + label + '.');
  for (const note of notes) {
    const key = JSON.stringify([note?.area, note?.text]);
    if (!plain(note?.area) || !plain(note?.text) || seen.has(key)) {
      throw new Error('Blank or duplicate changelog entry for ' + label + '.');
    }
    seen.add(key);
  }
}

function validate(target) {
  checkNotes(pending, 'pending changes');
  let newer;
  for (const entry of releases) {
    const { version, date, title, changes } = entry;
    const stamp = Date.parse(date);
    if (
      !isDesktopVersion(version) ||
      !plain(title) ||
      (entry.edition !== undefined &&
        !['Internal trial', 'Private preview'].includes(entry.edition)) ||
      !Number.isFinite(stamp) ||
      new Date(stamp).toISOString().slice(0, 10) !== date ||
      !changes?.length ||
      (newer && (compareDesktopVersions(newer.version, version) <= 0 || newer.date < date))
    ) {
      throw new Error('Invalid or out-of-order changelog for ' + version + '.');
    }
    checkNotes(changes, version);
    newer = entry;
  }
  if (!isDesktopVersion(target) || releases[0]?.version !== target) {
    throw new Error(
      'Missing changelog for Companion ' + target + '. Run npm run changelog:release first.',
    );
  }
}

// A shallow checkout with the PR merge's two parents is enough. Compare
// employee-visible code with the PR base, including new staged files locally.
function checkDiff(base) {
  if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('Use a full Git base commit.');
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
  const changed = git(
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    base,
    '--',
    'src',
    'src-tauri/src',
    'src-tauri/tauri.companion.conf.json',
    ':(top)python/pcmrp',
    ':(top)python/book_builder',
    ':(top)crates/pilot-client/src',
  );
  const software = changed
    .split('\0')
    .some(
      (path) =>
        /\.(css|jsx?|tsx?|py|rs|conf\.json)$/.test(path) &&
        !/(\.(test|spec)\.|\/(tests?\/|test_)|_test\.py$|[\/_]tests?\.rs$)/.test(path),
    );
  if (!software || !git('ls-tree', '--name-only', base, '--', historyFile)) return;
  const prior = JSON.parse(git('show', base + ':./' + historyFile));
  const current = [...pending, ...releases[0].changes];
  const previous = [...prior.pending, ...prior.releases[0].changes];
  if (
    releases[0].version === prior.releases[0].version &&
    !current.some(
      (note) => !previous.some((old) => old.area === note.area && old.text === note.text),
    )
  ) {
    throw new Error('Record the employee-visible change with npm run changelog:add.');
  }
}

function replace(path, contents) {
  writeFileSync(path + '.next', contents, { flag: 'wx' });
  renameSync(path + '.next', path);
}

async function record(action, first, second) {
  if (!first?.trim() || !second?.trim())
    throw new Error('Supply both arguments for ' + action + '.');
  if (action === 'add') {
    const area = first.trim();
    const text = second.trim();
    pending.push({ area, text });
  } else {
    if (!pending.length) throw new Error('Record at least one change before preparing a release.');
    if (!isDesktopVersion(first) || compareDesktopVersions(first, config.version) <= 0) {
      throw new Error('Supply a new version higher than ' + config.version + '.');
    }
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago' }).format(
      new Date(),
    );
    releases.unshift({ version: first, date, title: second.trim(), changes: pending.splice(0) });
  }
  validate(action === 'release' ? first : config.version);
  const next = await format(JSON.stringify(history), { parser: 'json', printWidth: 100 });
  if (action === 'release') {
    const updated = configText.replace(/("version"\s*:\s*)"[^"]+"/, '$1"' + first + '"');
    if (JSON.parse(updated).version !== first)
      throw new Error('Check the Companion version field.');
    replace(configFile, updated);
    try {
      replace(historyFile, next);
    } catch (error) {
      replace(configFile, configText);
      throw error;
    }
  } else {
    replace(historyFile, next);
  }
}

try {
  const [action, ...args] = process.argv.slice(2);
  validate((action === 'check' && process.env.COMPANION_GUIDE_VERSION) || config.version);
  if (action === 'check') {
    if (pending.length)
      throw new Error('Include pending changes with npm run changelog:release before packaging.');
  } else if (action === 'add' || action === 'release') {
    if (args.length !== 2) throw new Error('Supply exactly two arguments for ' + action + '.');
    await record(action, ...args);
  } else if (action === 'validate') {
    if (args.length) checkDiff(args[0]);
  } else {
    throw new Error('Use changelog:check, changelog:add or changelog:release.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
