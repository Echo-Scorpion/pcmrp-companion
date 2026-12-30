// From apps/aerial-book-builder, node --test --test-concurrency=1 src/service/procedureMediaStudio/sequence.browser.mjs
// Everything runs in memory on an offline Playwright page. Only synthetic pixels enter the encoder.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, expect } from '@playwright/test';
import { build } from 'esbuild';

const origin = 'https://video-steps.test';
let browser, bundle;
before(async () => {
  bundle = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents: [
        "import {StrictMode,useState} from 'react';",
        "import {createRoot} from 'react-dom/client';",
        "import './src/service/workspace.css';",
        "import {webm} from './src/service/procedureMediaStudio/webm';",
        "import {StepsFromVideo} from './src/service/procedureMediaStudio/StepsFromVideo';",
        "import {newProcedure,newStep} from './src/service/procedureWork';",
        "import {digest,uploadFiles} from './src/service/sopFiles';",
        'window.webm=webm;',
        'const commands={submit:(_owner,kind)=>window.rejectStudioCall(kind)};',
        'const owner={context:{instance_id:"practice",actor_sid:"operator"},supervise:false,valid:()=>true,commands};',
        'window.probeUpload=async()=>{',
        'const file=new Blob(["x"]),sha256=await digest(file);',
        'await uploadFiles(owner,[{sha256}],{[sha256]:file},"instruction",new AbortController().signal);',
        '};',
        "const root=createRoot(document.getElementById('root'));",
        "const source={...newProcedure({}),steps:[{...newStep(),title:'Existing',instruction:'Keep it.',warning:'Stop.',expected:'12 mm',link:{procedure_id:'CHECK',revision:'7'}}],translations:[{language:'es',title:'Véase',steps:[{...newStep(),warning:'Alto.'}]}]};",
        'function Editor({disabled}){',
        "const [draft,update]=useState(source);window.replace=()=>update({...source,title:'Other draft'});window.draft=draft;",
        'window.fillDraft=n=>update({...source,steps:Array.from({length:n},()=>({...source.steps[0]})),translations:[]});',
        'return <form onSubmit={e=>{e.preventDefault();window.submitted=true}}><StepsFromVideo owner={owner} disabled={disabled} draft={draft} apply={(content,at,items)=>{window.applied={content,at,items};update(content)}} /></form>}',
        'window.render=(disabled=false)=>root.render(<StrictMode><Editor disabled={disabled}/></StrictMode>);window.render();',
      ].join('\n'),
    },
    write: false,
    bundle: true,
    format: 'esm',
    outdir: 'in-memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false' },
  });
  browser = await chromium.launch();
});
after(async () => browser?.close());

const quiet = Object.freeze({ httpUploads: 0, sopUploads: 0, otherRequests: 0, otherCalls: 0 });
const shell = new Map([
  [origin + '/', 'document'],
  [origin + '/stdin.css', 'stylesheet'],
  [origin + '/stdin.js', 'script'],
]);

function fixtureRead(request) {
  return request.method() === 'GET' && shell.get(request.url()) === request.resourceType();
}

async function offlinePage(t, expected = quiet) {
  const page = await browser.newPage({
    offline: true,
    serviceWorkers: 'block',
    viewport: { width: 1100, height: 760 },
  });
  page.setDefaultTimeout(9000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  const attempts = { ...quiet };
  const context = page.context();
  // Count at request start, including requests cancelled before a response.
  // Local blob: video reads and data: previews do not leave the browser.
  context.on('request', (request) => {
    if (!/^https?:/.test(request.url()) || fixtureRead(request)) return;
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method())) attempts.otherRequests++;
    else attempts.httpUploads++;
  });
  await context.routeWebSocket('**/*', (socket) => {
    attempts.otherRequests++;
    return socket.close();
  });
  // The desktop sends files through the Lean command queue. Reject before
  // dispatch and retain only counts, even if a caller handles the rejection.
  await page.exposeFunction('rejectStudioCall', (kind) => {
    if (kind === 'sop-upload') attempts.sopUploads++;
    else attempts.otherCalls++;
    throw Error('Blocked by the offline studio fixture');
  });
  await page.addInitScript(() => {
    const deny = () => window.rejectStudioCall('device');
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: deny, getDisplayMedia: deny, enumerateDevices: deny },
    });
    window.__TAURI_INTERNALS__ = { invoke: () => window.rejectStudioCall('native') };
  });
  await context.route('**/*', async (route) => {
    if (!fixtureRead(route.request())) return route.abort();
    const { pathname } = new URL(route.request().url());
    if (pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/stdin.css"><main id="root" class="companion-workspace lean-area"></main><script type="module" src="/stdin.js"></script>',
      });
    const asset = bundle.outputFiles.find((f) => f.path.endsWith(pathname.slice(1)));
    if (!asset) return route.abort();
    return route.fulfill({
      contentType: pathname.endsWith('css') ? 'text/css' : 'application/javascript',
      body: Buffer.from(asset.contents),
    });
  });
  t.after(async () => {
    await page.close();
    assert.deepEqual(problems, []);
    assert.deepEqual(attempts, expected, 'outbound attempts through teardown');
  });
  await page.goto(origin);
  return { page, attempts };
}

test('the offline fixture counts blocked procedure and browser uploads', async (t) => {
  const expected = { ...quiet, sopUploads: 1, httpUploads: 1 };
  const { page, attempts } = await offlinePage(t, expected);
  assert.deepEqual(attempts, quiet);
  const outcomes = await page.evaluate(async () => {
    const results = await Promise.allSettled([
      window.probeUpload(),
      // A write to a known asset must be counted and refused, too.
      fetch('/stdin.js', { method: 'POST', body: 'x' }),
    ]);
    return results.map((result) => result.status);
  });
  assert.deepEqual(outcomes, ['rejected', 'rejected']);
  assert.deepEqual(attempts, expected);
});

async function editor(t) {
  const { page, attempts } = await offlinePage(t);
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    const chunks = [];
    const encoder = new VideoEncoder({
      output: (chunk) => chunks.push(chunk),
      error: (error) => {
        throw error;
      },
    });
    encoder.configure({ codec: 'vp8', width: 320, height: 180, framerate: 10, bitrate: 250000 });
    for (let i = 0; i < 30; i++) {
      ctx.fillStyle = i < 10 ? '#1166bb' : i < 20 ? '#ffb22a' : '#078552';
      ctx.fillRect(0, 0, 320, 180);
      ctx.font = 'bold 32px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.fillText('Part ' + (i + 1), 85, 100);
      const frame = new VideoFrame(canvas, { timestamp: i * 100000 });
      encoder.encode(frame, { keyFrame: i % 10 === 0 });
      frame.close();
    }
    await encoder.flush();
    encoder.close();
    window.file = window.webm(chunks, 320, 180, 3000);
    window.urls = new Set();
    const create = URL.createObjectURL.bind(URL),
      remove = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      window.urls.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      window.urls.delete(url);
      remove(url);
    };
  });
  return { page, noUploads: (phase) => assert.deepEqual(attempts, quiet, phase) };
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
async function open(page) {
  await button(page, 'Steps from video').click();
  await page.getByLabel('Local demonstration').evaluate((input) => {
    const transfer = new DataTransfer();
    transfer.items.add(window.file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.getByLabel('Step name').waitFor();
}
async function nameFrame(page, title, seconds) {
  await page.getByLabel('Frame seconds').fill(seconds);
  await page.getByLabel('Step name').fill(title);
}

test('reviews the selected pixels, optional clip, edits and ordering before one local insertion', async (t) => {
  const { page, noUploads } = await editor(t);
  await open(page);
  await nameFrame(page, 'Set the gauge', '0.25');
  await page.getByLabel('Include a silent clip').check();
  await page.getByLabel('Start seconds').fill('0.1');
  await page.getByLabel('End seconds').fill('0.2');
  await button(page, 'Review step').click();
  await expect(page.getByRole('alert')).toContainText('Choose a frame');
  await page.getByLabel('End seconds').fill('0.6');
  await button(page, 'Review step').click();
  await expect(page.getByRole('img', { name: 'Set the gauge' })).toBeVisible();
  await button(page, 'Enlarge frame 1').click();
  const enlarged = page.getByRole('dialog', { name: 'Set the gauge', exact: true });
  await expect(enlarged).toBeVisible();
  await expect.poll(() => enlarged.locator('img').evaluate((img) => img.naturalWidth)).toBe(320);
  await page.keyboard.press('Escape');
  await expect(enlarged).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await button(page, 'Watch clip 1').click();
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2);
  const [duration, muted] = await page.locator('video').evaluate((v) => [v.duration, v.muted]);
  assert.equal(duration, 0.5);
  assert.equal(muted, true);
  await nameFrame(page, 'Read 12 mm', '1.45');
  await button(page, 'Review step').click();
  await button(page, 'Move step 2 earlier').click();
  await button(page, 'Edit step 1').click();
  await nameFrame(page, 'Check the mark', '2.2');
  await button(page, 'Update preview').click();
  await nameFrame(page, 'Remove me', '2.5');
  await button(page, 'Review step').click();
  await button(page, 'Remove step 3').click();
  await expect(page.getByRole('img', { name: 'Remove me' })).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.applied), undefined);
  assert.equal(await page.evaluate(() => window.draft.steps.length), 1);
  for (const [width, height] of [
    [1100, 760],
    [720, 550],
    [380, 540],
  ]) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() => page.getByRole('dialog').evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    if (process.env.COMPANION_LEAN_VISUAL === '1')
      await page.screenshot({ path: '../../tmp/video-review-' + width + '.png' });
  }
  await button(page, 'See 2 previews').click();
  await expect(page.getByRole('heading', { name: 'Review sequence' })).toBeFocused();
  if (process.env.COMPANION_LEAN_VISUAL === '1')
    await page.screenshot({ path: '../../tmp/video-review-list.png' });
  await button(page, 'Back to frames').click();
  await expect(page.getByRole('slider', { name: 'Video position' })).toBeFocused();
  await button(page, 'See 2 previews').click();
  await button(page, 'Add 2 steps to draft').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const result = await page.evaluate(async () => {
    const { content, at, items } = window.applied;
    const colors = [];
    for (const { file } of items.filter((i) => i.media.mime.startsWith('image/'))) {
      const image = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      image.close();
      colors.push([...ctx.getImageData(5, 5, 1, 1).data]);
    }
    return {
      content,
      at,
      colors,
      submitted: !!window.submitted,
      files: items.map((i) => i.media.mime),
    };
  });
  assert.equal(result.at, 1);
  assert.equal(result.submitted, false);
  assert.deepEqual(
    result.content.steps.map((s) => s.title),
    ['Existing', 'Check the mark', 'Set the gauge'],
  );
  assert.equal(result.content.steps[0].link.revision, '7');
  assert.equal(result.content.steps[0].warning, 'Stop.');
  assert.equal(result.content.translations[0].steps[0].warning, 'Alto.');
  assert.equal(result.content.steps[1].instruction, '');
  assert.equal(result.content.steps[2].expected, '');
  assert.deepEqual(result.content.translations[0].steps[2].captions, ['', '']);
  assert.equal(result.content.steps[2].media[1].duration_ms, 500);
  assert.ok(result.colors[0][1] > 110 && result.colors[0][2] < 110);
  assert.ok(result.colors[1][2] > 145 && result.colors[1][0] < 50);
  assert.equal(result.files.length, 3);
  assert.equal(result.files[2], 'video/webm');
  assert.doesNotMatch(JSON.stringify(result.content), /blob:|data:image|procedure\.webm/);
  await page.waitForFunction(() => !window.urls.size);
  noUploads('manual review and local insertion');
});

test('cancelling mid-frame releases the video and a late result cannot update a new review', async (t) => {
  const { page, noUploads } = await editor(t);
  await open(page);
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      HTMLCanvasElement.prototype.toBlob = encode;
      window.finishFrame = () => encode.apply(this, args);
    };
  });
  await nameFrame(page, 'Late frame', '0.5');
  await button(page, 'Review step').click();
  await page.waitForFunction(() => !!window.finishFrame);
  await button(page, 'Cancel').click();
  await page.waitForFunction(() => !window.urls.size);
  noUploads('cancelling during frame encoding');
  await open(page);
  await page.evaluate(() => window.finishFrame());
  await nameFrame(page, 'New frame', '1.5');
  await button(page, 'Review step').click();
  await expect(page.getByRole('img', { name: 'New frame' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Late frame' })).toHaveCount(0);
  await button(page, 'Cancel').click();
  await page.waitForFunction(() => !window.urls.size);
  assert.equal(await page.evaluate(() => window.applied), undefined);
  noUploads('late frame and second cancellation');
});

test('cancellation, changed source and access removal leave the draft untouched and release local copies', async (t) => {
  const { page, noUploads } = await editor(t);
  for (const mode of ['cancel', 'stale', 'disabled']) {
    await open(page);
    await nameFrame(page, 'Temporary step', '0.5');
    await button(page, 'Review step').click();
    await expect(button(page, 'Add 1 step to draft')).toBeVisible();
    if (mode === 'disabled') await page.evaluate(() => window.render(true));
    else if (mode === 'stale') {
      await page.evaluate(() => window.replace());
      await expect(page.getByRole('alert')).toContainText('draft changed');
      await expect(button(page, 'Add 1 step to draft')).toHaveCount(0);
      await page.keyboard.press('Escape');
    } else await button(page, 'Cancel').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.waitForFunction(() => !window.urls.size);
    assert.equal(await page.evaluate(() => window.applied), undefined);
    assert.equal(await page.evaluate(() => window.draft.steps.length), 1);
    noUploads('manual review cleanup · ' + mode);
  }
});

test('suggestions stay local and optional until named, adjusted and reviewed', async (t) => {
  const { page, noUploads } = await editor(t);
  await open(page);
  await page.getByLabel('Frame seconds').fill('0.75');
  const suggestions = page.getByRole('list', { name: 'Suggested stills' });
  await expect(suggestions).toHaveCount(0);
  noUploads('before opting into discovery');
  await button(page, 'Find stills').click();
  const picks = suggestions.getByRole('button', { name: /^Preview still at/ });
  await expect(picks).toHaveCount(3);
  noUploads('three suggested stills');
  await expect(page.getByLabel('Frame seconds')).toHaveValue('0.75');
  await expect(page.getByLabel('Step name')).toHaveValue('');
  await expect(button(page, 'Review step')).toBeDisabled();
  assert.equal(await page.evaluate(() => window.applied), undefined);
  assert.equal(await page.evaluate(() => window.urls.size), 1);
  for (const width of [380, 1100]) {
    await page.setViewportSize({ width, height: 650 });
    await expect
      .poll(() => page.getByRole('dialog').evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
  }
  await suggestions
    .getByRole('button', { name: /^Remove suggestion at/ })
    .nth(1)
    .click();
  await expect(picks).toHaveCount(2);
  await picks.first().click();
  await expect(page.getByLabel('Step name')).toBeFocused();
  await expect(page.getByLabel('Step name')).toHaveValue('');
  await nameFrame(page, 'Seat the clip', '0.615');
  await button(page, 'Review step').click();
  await expect(picks).toHaveCount(1);
  await expect(page.getByText('Frame 0.615 s')).toBeVisible();
  await picks.first().click();
  await expect(button(page, 'Add 1 step to draft')).toBeDisabled();
  await page.getByLabel('Step name').fill('Check the clip');
  await button(page, 'Review step').click();
  await button(page, 'Move step 2 earlier').click();
  assert.equal(await page.evaluate(() => window.applied), undefined);
  noUploads('adjusting, naming and reordering suggested frames');
  await button(page, 'Add 2 steps to draft').click();
  const result = await page.evaluate(() => ({
    titles: window.applied.content.steps.map((s) => s.title),
    kinds: window.applied.items.map((item) => item.media.mime),
    content: JSON.stringify(window.applied.content),
  }));
  assert.deepEqual(result.titles, ['Existing', 'Check the clip', 'Seat the clip']);
  assert.equal(result.kinds.length, 2);
  assert.ok(result.kinds.every((mime) => mime.startsWith('image/')));
  assert.doesNotMatch(result.content, /data:image|blob:|procedure\.webm/);
  await page.waitForFunction(() => !window.urls.size);
  noUploads('adding suggested frames to the local draft');
});

test('desktop captions retry the same file and insert only the corrected, retained cues', async (t) => {
  const { page, noUploads } = await editor(t);
  await open(page);
  async function choose(text) {
    const [picker] = await Promise.all([
      page.waitForEvent('filechooser'),
      button(page, 'Draft from captions').click(),
    ]);
    await picker.setFiles({ name: 'gauge.vtt', mimeType: 'text/vtt', buffer: Buffer.from(text) });
  }
  const captions = [
    'WEBVTT',
    '',
    '00:00.100 --> 00:00.901',
    'Fit 21 washers.',
    'Keep the guard down.',
    '',
    '00:01.100 --> 00:01.901',
    'Discard this cue.',
    '',
    '00:02.100 --> 00:02.901',
    'Check 8 mm.',
  ].join('\n');
  const preview = button(page, 'Use these steps for preview');
  await choose(captions.replace('00:02.901', '00:03.901'));
  await expect(page.getByRole('alert')).toContainText('fit this draft and recording');
  await expect(preview).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.applied), undefined);

  await choose(captions);
  await expect(button(page, 'Remove suggestion 3')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await button(page, 'Edit suggested step 1').click();
  const words = page.getByRole('textbox', { name: 'Edit suggested step 1', exact: true });
  await expect(words).toHaveValue('Fit 21 washers.\nKeep the guard down.');
  await words.fill('Fit 12 washers.\nKeep the guard down.');
  await button(page, 'Remove suggestion 2').click();
  await expect(page.getByText('Discard this cue.', { exact: true })).toHaveCount(0);
  await preview.click();
  await expect(page.getByText('Frame 0.500 s · Mark 0.100–0.901 s')).toBeVisible();
  await expect(page.getByText('Frame 2.500 s · Mark 2.100–2.901 s')).toBeVisible();
  assert.equal(await page.evaluate(() => window.applied), undefined);
  assert.equal(await page.evaluate(() => window.draft.steps.length), 1);
  noUploads('reviewing local captions');
  await button(page, 'Add 2 steps to draft').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const result = await page.evaluate(() => ({
    steps: window.draft.steps.map((step) => [step.title, step.instruction]),
    photos: window.applied.items.map(({ media }) => [media.alt, media.mime.startsWith('image/')]),
    submitted: !!window.submitted,
  }));
  assert.deepEqual(result.steps, [
    ['Existing', 'Keep it.'],
    ['Fit 12 washers.', 'Fit 12 washers.\nKeep the guard down.'],
    ['Check 8 mm.', 'Check 8 mm.'],
  ]);
  assert.deepEqual(result.photos, [
    ['Fit 12 washers.', true],
    ['Check 8 mm.', true],
  ]);
  assert.equal(result.submitted, false);
  await page.waitForFunction(() => !window.urls.size);
  noUploads('inserting reviewed caption steps');
});

test('reviews more or fewer steps from the same corrected captions and retries a stopped preview', async (t) => {
  const { page, noUploads } = await editor(t);
  await open(page);
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    button(page, 'Draft from captions').click(),
  ]);
  const captions = [
    'WEBVTT',
    '',
    '00:00.100 --> 00:00.901',
    'Fit 21 washers. Do not exceed 2.5 mm.',
    '',
    '00:01.100 --> 00:01.901',
    'Close the guard.',
    '',
    '00:02.100 --> 00:02.901',
    'Inspect the seal.',
  ].join('\n');
  await picker.setFiles({ name: 'gauge.vtt', mimeType: 'text/vtt', buffer: Buffer.from(captions) });
  const clips = page.getByRole('checkbox', { name: /^Include a silent clip [0-9]+$/ });
  const more = button(page, 'More steps');
  const fewer = button(page, 'Fewer steps');
  const back = button(page, 'Back to previous steps');
  const preview = button(page, 'Use these steps for preview');
  await clips.nth(2).check();
  await button(page, 'Edit suggested step 1').click();
  const words = page.getByRole('textbox', { name: 'Edit suggested step 1', exact: true });
  await words.fill('');
  await expect(more).toBeDisabled();
  await expect(fewer).toBeDisabled();
  await words.fill('Fit 12 washers. Do not exceed 2.5 mm.');
  await fewer.click();
  await expect(clips).toHaveCount(2);
  await expect(clips.last()).toBeChecked();
  await expect(
    page.getByText('Fit 12 washers. Do not exceed 2.5 mm. Close the guard.'),
  ).toBeVisible();
  await back.click();
  await expect(clips).toHaveCount(3);
  await expect(page.getByText('0.100–0.901 s', { exact: true })).toBeVisible();
  await more.click();
  await expect(clips).toHaveCount(4);
  await expect(clips.last()).toBeChecked();
  await expect(more).toBeDisabled();
  await expect(page.getByText('Fit 12 washers.', { exact: true })).toBeVisible();
  await expect(page.getByText('Do not exceed 2.5 mm.', { exact: true })).toBeVisible();
  await expect(page.getByText(/21 washers/)).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.applied), undefined);
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      HTMLCanvasElement.prototype.toBlob = encode;
      window.finishFrame = () => encode.apply(this, args);
    };
  });
  await preview.click();
  await page.waitForFunction(() => !!window.finishFrame);
  await button(page, 'Stop preparation').click();
  await expect(clips.last()).toBeChecked();
  await preview.click();
  await page.evaluate(() => window.finishFrame());
  await expect(button(page, 'Add 4 steps to draft')).toBeVisible();
  await expect(page.getByText('Frame 2.500 s · Clip 2.100–2.901 s')).toBeVisible();
  await button(page, 'Review suggestions again').click();
  await back.click();
  await expect(clips).toHaveCount(3);
  await button(page, 'Keep existing previews').click();
  await expect(button(page, 'Add 4 steps to draft')).toBeEnabled();
  assert.equal(await page.evaluate(() => window.draft.steps.length), 1);
  noUploads('returning to the reviewed pictures');
  await button(page, 'Add 4 steps to draft').click();
  assert.deepEqual(
    await page.evaluate(() => window.applied.content.steps.map((s) => s.instruction)),
    [
      'Keep it.',
      'Fit 12 washers.',
      'Do not exceed 2.5 mm.',
      'Close the guard.',
      'Inspect the seal.',
    ],
  );
  assert.deepEqual(
    await page.evaluate(() => window.applied.content.steps.map((s) => s.media?.length ?? 0)),
    [0, 1, 1, 1, 2],
  );
  await page.waitForFunction(() => !window.urls.size);
  noUploads('inserting the chosen level of detail');
});

test('a removed interval stays out of edited pictures and clips through another review', async (t) => {
  const { page, noUploads } = await editor(t);
  await open(page);
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    button(page, 'Draft from captions').click(),
  ]);
  const captions = [
    'WEBVTT',
    '',
    '00:00.000 --> 00:00.500',
    'Open lid.',
    '',
    '00:00.500 --> 00:02.500',
    'Discard this cue.',
    '',
    '00:02.500 --> 00:03.000',
    'Shut lid.',
  ].join('\n');
  await picker.setFiles({ name: 'lid.vtt', mimeType: 'text/vtt', buffer: Buffer.from(captions) });
  await button(page, 'Remove suggestion 2').click();
  await button(page, 'Fewer steps').click();
  await expect(page.getByText('0.000–0.500 s · 2.500–3.000 s', { exact: true })).toBeVisible();
  await button(page, 'Edit suggested step 1').click();
  await page.getByRole('textbox', { name: 'Edit suggested step 1' }).fill('Open cap.\nShut lid.');
  const clip = (name) => page.getByRole('checkbox', { name, exact: true });
  await expect(clip('Include a silent clip 1')).toBeDisabled();
  const preview = button(page, 'Use these steps for preview');
  await preview.click();
  await button(page, 'Edit step 1').click();
  await expect(clip('Include a silent clip')).toBeDisabled();
  await page.getByLabel('Frame seconds').fill('1.5');
  await button(page, 'Update preview').click();
  await expect(page.getByRole('alert')).toContainText('inside the marked step');
  await button(page, 'Discard edits').click();
  await button(page, 'Review suggestions again').click();
  await button(page, 'More steps').click();
  await expect(clip('Include a silent clip 1')).toBeEnabled();
  await preview.click();
  await expect(page.getByText('Frame 0.249 s · Mark 0.000–0.500 s')).toBeVisible();
  await expect(page.getByText('Frame 2.749 s · Mark 2.500–3.000 s')).toBeVisible();
  await expect(page.getByText('Open cap.', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Open lid|Discard this cue/)).toHaveCount(0);
  await button(page, 'Cancel').click();
  assert.equal(await page.evaluate(() => window.applied), undefined);
  noUploads('editing suggestions with removed intervals');
});

test('removing the final suggestion also drops its previously prepared preview', async (t) => {
  const { page, noUploads } = await editor(t);
  await open(page);
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    button(page, 'Draft from captions').click(),
  ]);
  await picker.setFiles({
    name: 'single.vtt',
    mimeType: 'text/vtt',
    buffer: Buffer.from('WEBVTT\n\n00:00.100 --> 00:00.901\nReject this step.'),
  });
  await button(page, 'Use these steps for preview').click();
  const add = button(page, 'Add 1 step to draft');
  await expect(add).toBeEnabled();
  await button(page, 'Review suggestions again').click();
  await button(page, 'Remove suggestion 1').click();
  await expect(add).toHaveCount(0);
  await expect(button(page, 'Review suggestions again')).toHaveCount(0);
  await expect(page.getByText(/Reject this step/)).toHaveCount(0);
  await expect(button(page, 'Draft from captions')).toBeEnabled();
  assert.equal(await page.evaluate(() => window.applied), undefined);
  await button(page, 'Cancel').click();
  noUploads('removing the final suggestion');
});

test('the final free slot allows a single frame but cannot fit a scene comparison', async (t) => {
  const { page, noUploads } = await editor(t);
  await page.evaluate(() => window.fillDraft(39));
  await page.waitForFunction(() => window.draft.steps.length === 39);
  await open(page);
  await expect(button(page, 'Draft steps from screen changes')).toBeDisabled();
  await expect(button(page, 'Draft from captions')).toBeEnabled();
  await nameFrame(page, 'Inspect the lid', '0.5');
  await button(page, 'Review step').click();
  await expect(button(page, 'Add 1 step to draft')).toBeEnabled();
  await button(page, 'Cancel').click();
  assert.equal(await page.evaluate(() => window.draft.steps.length), 39);
  noUploads('one slot left');
});

test('regroups silent scene changes without rescanning or assuming an action', async (t) => {
  const { page, noUploads } = await editor(t);
  await open(page);
  await button(page, 'Draft steps from screen changes').click();
  const prompts = page.getByRole('listitem').filter({ hasText: /Compare / });
  await expect(prompts).toHaveCount(3);
  await button(page, 'Fewer steps').click();
  await expect(prompts).toHaveCount(2);
  await expect(button(page, 'Fewer steps')).toBeDisabled();
  await expect(prompts.last()).toContainText('Compare the whole view');
  await button(page, 'More steps').click();
  await expect(prompts).toHaveCount(3);
  await expect(button(page, 'More steps')).toBeDisabled();
  await button(page, 'Fewer steps').click();
  await button(page, 'Use these steps for preview').click();
  await expect(button(page, 'Add 2 steps to draft')).toBeEnabled();
  await button(page, 'Edit step 1').click();
  await expect(button(page, 'Review suggestions again')).toBeDisabled();
  await page.getByLabel('Step name').fill('Verify the guard');
  await button(page, 'Update preview').click();
  await expect(button(page, 'Review suggestions again')).toHaveCount(0);
  await button(page, 'Add 2 steps to draft').click();
  assert.equal(
    await page.evaluate(() => window.applied.content.steps[1].title),
    'Verify the guard',
  );
  await page.waitForFunction(() => !window.urls.size);
  noUploads('reviewing silent scene changes');
});

test('stopping discovery, changing the draft and losing access abandon a delayed reader', async (t) => {
  const { page, noUploads } = await editor(t);
  for (const mode of ['stop', 'cancel', 'stale', 'disabled']) {
    await open(page);
    await page.getByLabel('Frame seconds').fill('0.625');
    await page.evaluate(() => {
      const make = document.createElement.bind(document);
      window.reader = undefined;
      document.createElement = (tag, ...args) => {
        const element = make(tag, ...args);
        if (tag === 'video') {
          document.createElement = make;
          element.addEventListener('loadeddata', (e) => e.stopImmediatePropagation(), {
            once: true,
            capture: true,
          });
          window.reader = element;
        }
        return element;
      };
    });
    await button(page, 'Find stills').click();
    await expect(button(page, 'Stop search')).toBeVisible();
    await page.waitForFunction(() => window.reader?.readyState >= 2);
    noUploads('discovery in progress · ' + mode);
    if (mode === 'stop') {
      await button(page, 'Stop search').click();
      await expect(page.getByLabel('Frame seconds')).toHaveValue('0.625');
      await expect(button(page, 'Find stills')).toBeEnabled();
    } else if (mode === 'cancel') {
      await button(page, 'Cancel').click();
    } else if (mode === 'stale') {
      await page.evaluate(() => window.replace());
      await expect(page.getByRole('alert')).toContainText('draft changed');
    } else await page.evaluate(() => window.render(true));
    await page.waitForFunction(() => window.reader.getAttribute('src') === null);
    await page.evaluate(() => window.reader.dispatchEvent(new Event('loadeddata')));
    await expect(page.getByRole('list', { name: 'Suggested stills' })).toHaveCount(0);
    noUploads('reader released and late loadeddata dispatched · ' + mode);
    if (mode === 'stop') {
      await page.getByLabel('Step name').fill('Chosen by hand');
      await button(page, 'Review step').click();
      await expect(button(page, 'Add 1 step to draft')).toBeVisible();
    }
    if (mode === 'stop' || mode === 'stale') await button(page, 'Cancel').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.waitForFunction(() => !window.urls.size);
    assert.equal(await page.evaluate(() => window.applied), undefined);
    assert.equal(await page.evaluate(() => window.draft.steps.length), 1);
    noUploads('discovery cleanup · ' + mode);
  }
});
