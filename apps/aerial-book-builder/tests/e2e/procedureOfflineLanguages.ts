import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { lstat, mkdtemp, readdir, readFile, realpath, rmdir, unlink } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import type { DesktopTranslation } from './procedureTranslationFixture';

const sample = 'remote::procedure_translation::languages::rehearsal::offline_language_onboarding';
const pinnedPack = 'madlad400-aa32bbdeba7880eff2096ec044cb155a340a9400';
const scratchName =
  /^companion-translation-test-[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

async function directory(path: string) {
  const info = await lstat(path, { bigint: true });
  assert(info.isDirectory() && !info.isSymbolicLink());
  assert.equal((await realpath(path)).toLowerCase(), path.toLowerCase());
  return info;
}

// Validate the whole Rust Scratch layout before unlinking any files. Never follow a
// link, recurse into unknown directories or remove a sibling rehearsal's copy.
async function removeScratch(scratch: string) {
  await directory(scratch);
  const files: string[] = [];
  let pack: string | undefined;
  for (const item of await readdir(scratch, { withFileTypes: true })) {
    if (item.isFile() && [`${pinnedPack}.lock`, `${pinnedPack}.partial`].includes(item.name)) {
      files.push(join(scratch, item.name));
      continue;
    }
    assert(!pack && item.isDirectory() && item.name === pinnedPack);
    pack = join(scratch, item.name);
    await directory(pack);
    const allowed = ['config.json', 'shared_vocabulary.json', 'spiece.model', 'model.bin'];
    for (const file of await readdir(pack, { withFileTypes: true })) {
      assert(file.isFile() && allowed.includes(file.name));
      files.push(join(pack, file.name));
    }
  }
  for (const file of files) await unlink(file);
  if (pack) await rmdir(pack);
  await rmdir(scratch);
}

// Called only after child close or a failed spawn. Retry short Windows sharing
// violations with a fresh identity and layout check on every attempt.
async function removePrivateCopy(root: string, owner: Awaited<ReturnType<typeof directory>>) {
  let leftover = false;
  for (let attempt = 0; ; attempt++) {
    try {
      const current = await directory(root);
      assert(current.dev === owner.dev && current.ino === owner.ino);
      const entries = await readdir(root, { withFileTypes: true });
      if (entries.length) {
        leftover = true;
        const [entry] = entries;
        assert.equal(entries.length, 1);
        assert(entry.isDirectory() && scratchName.test(entry.name));
        await removeScratch(join(root, entry.name));
      }
      await rmdir(root);
      return leftover;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt === 3 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(code ?? '')) throw error;
      await delay(100 * (attempt + 1));
    }
  }
}

// The ordinary browser suite uses only a few synthetic bytes. This opt-in
// branch has one local Rust process with a fresh destination. Its only inputs
// are the fixed sample command and the four read-only, separately staged files.
export async function createRehearsalFolder() {
  const parent = resolve('../../tmp');
  await directory(parent);
  const temporary = await mkdtemp(join(parent, 'translation-private-'));
  const owner = await directory(temporary);
  return { temporary, release: () => removePrivateCopy(temporary, owner) };
}

export async function withOfflineLanguages(run: (desktop: DesktopTranslation) => Promise<void>) {
  const binary = process.env.COMPANION_TEST_ASSIST_BINARY;
  const model = process.env.COMPANION_TEST_MODEL_BUILD;
  const hash = process.env.COMPANION_TEST_MODEL_PIN;
  const data = process.env.COMPANION_TEST_LANGUAGE_DATA;
  assert(binary && isAbsolute(binary) && /^app_lib-[0-9a-f]{16}\.exe$/i.test(basename(binary)));
  assert(model && isAbsolute(model) && data && isAbsolute(data));
  assert(hash && /^[0-9a-f]{64}$/.test(hash));
  assert.equal(
    createHash('sha256')
      .update(await readFile(join(model, 'manifest.json')))
      .digest('hex'),
    hash,
  );

  const { temporary, release } = await createRehearsalFolder();
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(binary, ['--exact', sample, '--ignored', '--nocapture'], {
      windowsHide: true,
      shell: false,
      stdio: 'pipe',
      env: {
        SystemRoot: process.env.SystemRoot,
        SystemDrive: process.env.SystemDrive,
        WINDIR: process.env.WINDIR,
        TEMP: temporary,
        TMP: temporary,
        COMPANION_TEST_MODEL_BUILD: model,
        COMPANION_TEST_MODEL_PIN: hash,
        COMPANION_TEST_LANGUAGE_DATA: data,
      },
    });
  } catch (error) {
    await release();
    throw error;
  }
  const waiting = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let serial = 0,
    failure: Error | undefined;
  let closing = false;
  let diagnostics = '';
  function failed(error: Error) {
    failure ??= error;
    for (const request of waiting.values()) request.reject(error);
    waiting.clear();
  }
  child.on('error', failed);
  child.stdin.on('error', failed);
  child.stderr.on('error', failed);
  child.stderr.setEncoding('utf8').on('data', (part) => {
    diagnostics = (diagnostics + part).slice(-1500);
  });
  const done = new Promise<void>((resolve) =>
    child.once('close', (status) => {
      if (!closing || status !== 0 || waiting.size || serial === 0)
        failed(Error('Offline rehearsal stopped (' + status + '): ' + diagnostics));
      resolve();
    }),
  );
  const replies = createInterface({ input: child.stdout });
  replies.on('error', failed);
  replies.on('line', (line) => {
    const marker = 'COMPANION_LANGUAGE ';
    const start = line.indexOf(marker);
    if (start < 0) return;
    try {
      const response = JSON.parse(line.slice(start + marker.length));
      const item = waiting.get(response.sequence);
      assert(item, 'Unexpected native result');
      waiting.delete(response.sequence);
      if (response.error) item.reject(Error(response.error));
      else item.resolve(response.value);
    } catch {
      failed(Error('Unexpected offline rehearsal reply'));
    }
  });
  try {
    await once(child, 'spawn');
    await run(async (command, expected_context) => {
      if (failure) throw failure;
      if (closing || !child.stdin.writable) throw Error('Offline rehearsal is closing');
      const sequence = ++serial;
      const message = JSON.stringify([sequence, { command, expected_context }]) + '\n';
      assert(Buffer.byteLength(message) < 8192);
      return new Promise((resolve, reject) => {
        waiting.set(sequence, { resolve, reject });
        child.stdin.write(message);
      });
    });
  } finally {
    // Teardown can race late browser requests. Stop accepting them before sending EOF.
    closing = true;
    if (child.stdin.writable) child.stdin.end();
    await done;
    if (await release()) failed(Error('The native rehearsal left private files behind after exit'));
  }
  if (failure) throw failure;
}
