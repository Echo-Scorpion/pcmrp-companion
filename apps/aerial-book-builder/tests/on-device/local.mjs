// An opt-in browser test. The only native executable is an isolated Rust
// unit test binary. Nothing here starts the desktop, service or downloaded UI.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const testBinary = process.env.COMPANION_TEST_ASSIST_BINARY;
const model = process.env.COMPANION_TEST_MODEL_BUILD;
const hash = process.env.COMPANION_TEST_MODEL_PIN;
const wave = process.env.COMPANION_TEST_VOICE_PCM;
const sample = 'remote::procedure_translation::tests::browser::one_offline_example';
const root = 'https://practice.invalid';
export const skip = testBinary ? false : 'requires the isolated Rust model rehearsal';
export const button = (page, name) => page.getByRole('button', { name, exact: true });
const sha = (data) => createHash('sha256').update(data).digest('hex');

async function native(input) {
  const allowed = [
    'availability',
    'speech_status',
    'writer_status',
    'transcribe',
    'translate',
    'draft',
  ];
  assert(allowed.includes(input.action));
  const bytes = JSON.stringify(input);
  assert(Buffer.byteLength(bytes) <= 2 * 1024 * 1024);
  const result = await new Promise((resolve, reject) => {
    const child = spawn(testBinary, ['--exact', sample, '--ignored', '--nocapture'], {
      windowsHide: true,
      timeout: 120000,
      shell: false,
      stdio: 'pipe',
      env: {
        SystemRoot: process.env.SystemRoot,
        WINDIR: process.env.WINDIR,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        COMPANION_TEST_MODEL_BUILD: model,
        COMPANION_TEST_MODEL_PIN: hash,
      },
    });
    let output = '';
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.stderr.resume();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (part) => {
      output += part;
      if (output.length > 2 * 1024 * 1024) child.kill();
    });
    child.on('close', (code) =>
      code === 0 ? resolve(output) : reject(Error('Native rehearsal failed on ' + input.action)),
    );
    child.stdin.end(bytes);
  });
  const messages = result.split(/\r?\n/).filter((row) => row.startsWith('COMPANION_SAMPLE '));
  assert.equal(messages.length, 1);
  return JSON.parse(messages[0].slice('COMPANION_SAMPLE '.length));
}

export async function open(t, view) {
  assert(isAbsolute(testBinary) && /^app_lib-[0-9a-f]{16}\.exe$/.test(basename(testBinary)));
  assert(isAbsolute(model) && isAbsolute(wave));
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(sha(await readFile(join(model, 'manifest.json'))), hash);
  const pcm = await readFile(wave);
  assert(pcm.length > 16000 && pcm.length < 800000 && pcm.length % 2 === 0);
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('controls.jsx', import.meta.url))],
    bundle: true,
    write: false,
    outdir: 'in-memory',
    jsx: 'automatic',
    format: 'esm',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false' },
  });
  const browser = await chromium.launch({
    args: [
      '--use-fake-device-for-media-stream',
      '--mute-audio',
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({
    offline: true,
    serviceWorkers: 'block',
    permissions: [],
    viewport: { width: 1180, height: 840 },
  });
  const errors = [],
    calls = [];
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin === root) {
      if (pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><meta charset="utf-8"><main></main><script type="module" src="/controls.js"></script>',
        });
      if (pathname === '/controls.js')
        return route.fulfill({
          contentType: 'text/javascript',
          body: Buffer.from(
            bundle.outputFiles.find((f) => f.path.endsWith('controls.js')).contents,
          ),
        });
    }
    errors.push('Unexpected resource');
    return route.abort();
  });
  await page.exposeFunction('localCommand', async (method, params) => {
    try {
      assert.equal(method, 'service.procedure.translate');
      assert.deepEqual(params.expected_context, { instance_id: 'practice', actor_sid: 'author' });
      const command = params.command;
      const type = command.action === 'draft' ? command.request.kind : command.action;
      calls.push(type);
      if (view === 'unavailable' && type.endsWith('status')) return { available: false };
      const result = await native(command);
      if (type.endsWith('status') || type === 'availability') assert.equal(result.available, true);
      return result;
    } catch (error) {
      errors.push(error.message);
      throw error;
    }
  });
  await page.addInitScript(
    ({ view, encoded }) => {
      window.view = view;
      window.pcm = encoded;
      window.__TAURI_INTERNALS__ = {
        invoke: async (method, { method: name, params }) => {
          if (method !== 'sidecar_call') throw Error('Unexpected command');
          return window.localCommand(name, params);
        },
      };
      // Use the shipped pack. Do not use browser speech, operating system
      // dictation, downloaded translation models or an outside AI service.
      for (const name of [
        'SpeechRecognition',
        'webkitSpeechRecognition',
        'Translator',
        'LanguageModel',
      ])
        Object.defineProperty(window, name, { value: undefined, configurable: true });
      navigator.mediaDevices.getUserMedia = async ({ video, audio }) => {
        if (video !== false || audio !== true) throw Error('Only the example speech is available');
        if (window.refuse) throw new DOMException('Fixture refused', 'NotAllowedError');
        return window.soundtrack();
      };
    },
    { view, encoded: pcm.toString('base64') },
  );
  await page.goto(root);
  assert.deepEqual(errors, []);
  return { page, errors, calls };
}
