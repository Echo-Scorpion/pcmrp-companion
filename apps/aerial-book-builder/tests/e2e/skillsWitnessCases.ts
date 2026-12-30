import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { expect, test, type Page, type Locator, type Browser } from '@playwright/test';
import jsQR from 'jsqr';
import type {
  RecordAssessment,
  SkillsSignatures,
  ServiceContext,
  SkillsUpload,
} from '../../src/service/generated/types.gen';
import { home, nav, button, screen as movieSize, type GuideMovie } from './guideMovie';
import { pilotFor } from './pilotFixture';
import { practiceSite } from './skillsPracticeSite';

const site = 'https://capture.example/capture/';
const ticket = 'A'.repeat(32);
const ticket_sha256 = createHash('sha256').update(ticket).digest('hex');
const pair_id = 'C' + ticket_sha256.slice(0, 24).toUpperCase();
// ReportLab, error correction M, with the invented witness ticket above.
const qr = [
  '1111111011000110001100000010101111111',
  '1000001001010010110011000000101000001',
  '1011101001011100011111010001101011101',
  '1011101010001000101110010111101011101',
  '1011101011011010001000010111001011101',
  '1000001010101111101100000110101000001',
  '1111111010101010101010101010101111111',
  '0000000010010001011101001011000000000',
  '1000101110100111001100111100011111001',
  '1011010100001110110110000110101010010',
  '1111101011000000110011111011010100100',
  '0100100101101110011001010011101000110',
  '0110111010110111010111101000011100011',
  '0111000111101100110010111101100011001',
  '1110101011100011001011111001110111100',
  '1100100101110001000111011010100110100',
  '0010001111010001100010101100011111101',
  '0010010100001000001100000010101010010',
  '1010001101100001011101111001010100100',
  '0011010010111011110111110001100000110',
  '0001111010000000110011101000111100000',
  '0011010111011011001010110111110110001',
  '0000101100000001010011110001010111100',
  '1000000001111110111011011011000110100',
  '0011111010000110001110111100011111101',
  '1100100111110110110110000110101010000',
  '0010101010010000101011011001010100100',
  '0011110101001110010001110011110000100',
  '1101111111110101110111101000111110000',
  '0000000010110101111000110111100010001',
  '1111111011011101001001110000101010000',
  '1000001001010010100101010010100011100',
  '1011101011001100100110101100111111101',
  '1011101001101010001100000010011100001',
  '1011101001110111011011011010101000100',
  '1000001000010101111001010011110010110',
  '1111111011111010110101100001011100011',
];
const today = '2026-12-20';
const expiry = '2027-12-20';
const trainer = 'Sam Supervisor';
const note = 'Private measurement at fixture 9';
const target = {
  employee_id: 'E-08',
  employee: 'Eli Sample',
  skill_id: 'GAUGE',
  skill: 'Inspect clip',
  level: 3,
  station: 'Bay 4',
  shift: 'Day',
};
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function click(target: Locator, film?: GuideMovie) {
  return film ? film.click(target) : target.click();
}

async function desktop(page: Page, film?: GuideMovie) {
  const state = {
    context: undefined as ServiceContext | undefined,
    record: undefined as RecordAssessment | undefined,
    upload: undefined as SkillsUpload | undefined,
    signatures: undefined as SkillsSignatures | undefined,
    active: false,
    stale: false,
    writes: [] as string[],
    saved: [] as RecordAssessment[],
    seconds: 880,
  };
  await pilotFor(page, ['skills']);
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    const { expected_context: context, ...body } = JSON.parse(raw);
    const ok = (data: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, ...data },
    });
    const denied = { status: 409, data: { error: 'sop_pair' } };
    const assessment = state.saved[0]?.assessment;
    const version = assessment ? '2' : '1';
    const row = {
      version,
      target,
      assessed_on: assessment?.assessed_on ?? null,
      level: assessment?.level ?? null,
      expires_on: assessment?.expires_on ?? null,
      current_revision: null,
      assessed_revision: null,
      reverify_since: null,
      gaps: assessment ? [] : ['unassessed'],
      require_signatures: true,
    };
    if (id) state.writes.push(path);
    if (path === '/lean/skills') return ok({ today, items: [row], next_offset: null });
    if (path === '/lean/skill-history')
      return ok({
        today,
        next_offset: null,
        events: [
          {
            version,
            target,
            assessment: assessment ?? null,
            has_signatures: !!assessment?.signatures,
            recorded_at: today + 'T14:02:00Z',
            recorded_by: context.actor_sid,
            recorded_by_name: trainer,
          },
        ],
      });
    if (path === '/lean/skills-witness-desk' && !id) {
      if (!body.pair_id) return ok({ state: 'offer', pair_id, qr, ticket_sha256 });
      if (
        !state.active ||
        state.stale ||
        body.pair_id !== pair_id ||
        !isDeepStrictEqual(body.record, state.record)
      )
        return denied;
      const timing = { pair_id, remaining_seconds: state.seconds };
      return ok(
        state.signatures
          ? { ...timing, state: 'ready', operator: target.employee, trainer }
          : { ...timing, state: 'waiting' },
      );
    }
    if (path === '/lean/skills-pair' && id) {
      if (body.pair_id !== pair_id) return denied;
      if (body.action === 'open') {
        if (
          body.ticket_sha256 !== ticket_sha256 ||
          !isDeepStrictEqual(context, body.record?.expected_context) ||
          body.record.assessment?.signatures
        )
          return denied;
        state.active = true;
        state.context = context;
        state.record = body.record;
      } else if (body.action === 'close' && !body.record && !body.ticket_sha256) {
        state.active = false;
        state.signatures = undefined;
      } else return denied;
      return ok({ outcome: 'saved', reference: pair_id, revision: state.active ? '1' : '2' });
    }
    if (path === '/lean/skills-upload' && id) {
      if (body.data_base64 !== png || body.upload_id !== state.record?.upload_id) return denied;
      state.upload = body;
      return ok({
        outcome: 'saved',
        reference: body.upload_id,
        revision: String(body.file.byte_length),
      });
    }
    if (path === '/lean/assess' && id) {
      const { witness_pair_id, ...rest } = body;
      if (
        !state.active ||
        state.stale ||
        !state.signatures ||
        witness_pair_id !== pair_id ||
        !isDeepStrictEqual({ ...rest, expected_context: context }, state.record) ||
        body.upload_id !== state.upload?.upload_id
      )
        return denied;
      state.saved.push({
        ...state.record!,
        assessment: { ...body.assessment, signatures: state.signatures },
      });
      state.active = false;
      return ok({
        outcome: 'assessed',
        reference: target.employee_id + '/' + target.skill_id,
        revision: '2',
      });
    }
    throw Error('Unexpected witness route ' + path);
  });
  await home(page);
  await click(nav(page, 'Skills'), film);
  await click(page.getByRole('button', { name: /Not assessed/ }), film);
  await page.getByLabel('Assessed level').selectOption('3');
  await film?.show(page.getByLabel('Assessed level'));
  await page.getByLabel('Expires on (optional)').fill(expiry);
  await film?.show(page.getByLabel('Expires on (optional)'));
  await page.getByLabel('Training evidence').fill(note);
  await film?.show(page.getByLabel('Training evidence'));
  const open = async () => {
    await click(button(page, 'Sign on a phone or tablet'), film);
    const dialog = page.getByRole('dialog', { name: 'Sign on a phone or tablet' });
    await expect(dialog).toContainText('Assessed level 3');
    await expect(dialog).toContainText(note);
    await click(button(dialog, 'Make phone code'), film);
    const image = dialog.getByRole('img', { name: 'Private phone code' });
    await expect(image).toBeVisible();
    await expect(dialog).toContainText('7040');
    await film?.show(image);
    return { dialog, image };
  };
  return { state, open };
}

test('Skills witness · closing a code discards it and keeps the desktop evidence @skills-walkthrough', async ({
  page,
}) => {
  const { state, open } = await desktop(page);
  const { dialog, image } = await open();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(image).toHaveCount(0);
  await button(dialog, 'Check phone').click();
  await expect(image).toBeVisible();
  state.stale = true;
  await button(dialog, 'Check phone').click();
  await expect(dialog.getByRole('alert')).toContainText('phone link is unavailable');
  await expect(image).toHaveCount(0);
  await button(dialog, 'Close code').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel('Training evidence')).toHaveValue(note);
  await expect(page.getByLabel('Trainer signature', { exact: true })).toBeEditable();
  expect(state.active).toBe(false);
  expect(state.writes).toEqual(['/lean/skills-pair', '/lean/skills-pair']);
  expect(state.saved).toHaveLength(0);
});

test('Skills witness · expired marks disappear and cannot be recorded @skills-walkthrough', async ({
  page,
}) => {
  await page.clock.install();
  const { state, open } = await desktop(page);
  const { dialog } = await open();
  state.signatures = { trainer: { name: trainer }, operator: { name: target.employee } };
  await button(dialog, 'Check phone').click();
  await expect(dialog).toContainText('Both signatures received');
  await page.clock.fastForward(901000);
  await expect(dialog).toContainText('This code expired.');
  await expect(button(dialog, 'Record assessment')).toHaveCount(0);
  await button(dialog, 'Close code').click();
  expect(state.saved).toHaveLength(0);
});

async function scan(image: Locator) {
  const { pixels, width, height } = await image.evaluate(
    async (element, bytes) => {
      const bitmap = await createImageBitmap(
        new Blob([Uint8Array.from(bytes)], { type: 'image/png' }),
      );
      const { width, height } = bitmap;
      const canvas = element.ownerDocument.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      return { width, height, pixels: Array.from(context.getImageData(0, 0, width, height).data) };
    },
    Array.from(await image.screenshot()),
  );
  const address = jsQR(Uint8ClampedArray.from(pixels), width, height)?.data;
  if (address !== site + '#witness=' + ticket) throw Error('Unreadable practice signature code');
  return address;
}

// Exercise touch input in an isolated Chromium context with the same page and
// CSP used by Capture. The browser cannot reach a real staff host.
export async function signOnDevice(page: Page, browser: Browser, width: number, film?: GuideMovie) {
  film?.chapter('Review the result together');
  const { state, open } = await desktop(page, film);
  await page.getByLabel('Evidence type').selectOption('certificate');
  await film?.show(page.getByLabel('Evidence type'));
  await page.getByLabel('Trainer or provider').fill('Private provider');
  await film?.show(page.getByLabel('Trainer or provider'));
  await page.getByLabel('Attach external certificate').setInputFiles({
    name: 'permit.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  });
  await expect(page.getByText(/permit.png · PNG/)).toBeVisible();
  await film?.show(page.getByText(/permit.png · PNG/));
  const { dialog, image } = await open();
  const address = await scan(image);
  const files = await practiceSite(
    film && process.env.COMPANION_GUIDE_TABLET === '1' ? 'guide-capture-web' : 'capture-web',
  );
  const device = await browser.newContext({
    viewport: film ? movieSize : { width, height: 870 },
    reducedMotion: 'reduce',
    hasTouch: true,
    isMobile: true,
    serviceWorkers: 'block',
    locale: 'en-US',
  });
  const errors: string[] = [];
  try {
    const screen = await device.newPage();
    screen.on('pageerror', (e) => errors.push(e.message));
    let authorized = false;
    let writes = 0;
    const context = state.context!;
    const envelope = { contract: 'companion-v1', context };
    const scope = { ticket, expected_context: context };
    await device.route('**/*', async (route) => {
      const request = route.request();
      const refuse = () => {
        errors.push('Unexpected request to ' + request.url());
        return route.abort();
      };
      if (!request.url().startsWith(site)) return refuse();
      const path = request.url().slice(site.length);
      if (request.method() === 'GET') {
        const asset = files(path);
        if (!asset) return refuse();
        return route.fulfill(asset);
      }
      if (request.method() !== 'POST') return refuse();
      const headers = await request.allHeaders();
      const body = request.postDataJSON();
      expect(headers['x-pcmrp-contract']).toBe('companion-v1');
      expect(headers.referer).not.toContain(ticket);
      expect(headers.origin).toBe(new URL(site).origin);
      if (path === 'api/session') {
        expect(body).toEqual({});
        return route.fulfill({ json: envelope });
      }
      if (!state.active || !authorized)
        return route.fulfill({ status: 403, json: { error: 'forbidden' } });
      if (path === 'api/witness') {
        expect(body).toEqual(scope);
        expect(headers['x-pcmrp-command-id']).toBeUndefined();
        const grade = state.record!.assessment;
        return route.fulfill({
          json: {
            ...envelope,
            state: state.signatures ? 'ready' : 'waiting',
            code: pair_id.slice(-4),
            remaining_seconds: 870,
            trainer,
            employee: target.employee,
            employee_id: target.employee_id,
            skill: target.skill,
            skill_id: target.skill_id,
            level: grade.level,
            assessed_on: grade.assessed_on,
            expires_on: grade.expires_on,
          },
        });
      }
      if (path !== 'api/sign') return refuse();
      expect(headers['x-pcmrp-command-id']).toMatch(/^[a-f0-9-]{36}$/);
      const pair: SkillsSignatures = body.signatures;
      expect(body).toEqual({
        ...scope,
        confirmed: true,
        signatures: {
          trainer: { name: trainer, ink: expect.any(Array) },
          operator: { name: target.employee, ink: expect.any(Array) },
        },
      });
      expect(pair.trainer.ink![0].length).toBeGreaterThan(2);
      expect(pair.operator.ink![0].length).toBeGreaterThan(2);
      expect(pair.operator.ink).not.toEqual(pair.trainer.ink);
      writes++;
      state.signatures = pair;
      return route.fulfill({
        json: { ...envelope, outcome: 'saved', revision: '1', reference: pair_id },
      });
    });
    const privateText =
      /Eli Sample|Sam Supervisor|E-08|GAUGE|Inspect clip|Private provider|Private measurement/;
    const scanAgain = async () => {
      // A second QR scan opens a document, not just a new hash in the
      // previous page whose original fragment has already been erased.
      await screen.goto('about:blank');
      await screen.goto(address);
      await expect(screen).toHaveURL(site);
    };
    const denied = async () => {
      await scanAgain();
      await expect(screen.locator('main')).toContainText('phone link is unavailable');
      await expect(screen.locator('body')).not.toContainText(privateText);
    };
    await denied();
    authorized = true;
    await scanAgain();
    const visit = screen.locator('main');
    await expect(visit).toContainText('Eli Sample');
    // Simulate the browser visibility transition in headless Chromium.
    // Neither the invitation nor the previous response can reopen a revoked screen.
    await screen.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(visit).not.toContainText(privateText);
    authorized = false;
    await screen.evaluate(() => {
      Reflect.deleteProperty(document, 'hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(visit).toContainText('phone link is unavailable');
    await expect(visit).not.toContainText(privateText);
    expect(writes).toBe(0);
    authorized = true;
    await scanAgain();
    await expect(visit).toContainText('Eli Sample');
    await expect(visit).toContainText('Inspect clip');
    await expect(visit).toContainText('Independent');
    await expect(visit).toContainText('7040');
    await expect(visit).toContainText(expiry);
    await expect(visit).not.toContainText(
      /E-19|Private provider|Private measurement|permit.png|S-1-5-/,
    );
    await expect(visit.getByRole('textbox')).toHaveCount(0);
    await expect(visit.getByRole('combobox')).toHaveCount(0);
    expect(await screen.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    film?.chapter('Collect two signatures');
    await film?.show(visit.locator('.entry:has(h1) > strong'));
    await film?.show(visit.getByRole('heading', { name: target.skill }));
    await film?.show(visit.locator('.witness-level'));
    await film?.show(visit.locator('.verify strong'));
    const submit = button(visit, 'Send both signatures');
    const verified = screen.getByRole('checkbox', { name: 'We both reviewed this result.' });
    const trainerPad = screen.getByRole('region', { name: 'Trainer signature' });
    const operatorPad = screen.getByRole('region', { name: 'Operator signature' });
    const input = await device.newCDPSession(screen);
    async function draw(area: Locator, height: number) {
      const pad = area.getByRole('img');
      await pad.scrollIntoViewIfNeeded();
      const rect = (await pad.boundingBox())!;
      const point = (x: number, y: number) => [
        { x: rect.x + x * rect.width, y: rect.y + y * rect.height },
      ];
      await input.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: point(0.15, height),
      });
      for (const [x, y] of [
        [0.25, 0.3],
        [0.34, height],
        [0.5, 0.4],
        [0.75, height],
      ]) {
        await input.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: point(x, y),
        });
      }
      await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(area.locator('polyline')).toHaveCount(1);
    }
    await draw(trainerPad, 0.55);
    await film?.show(trainerPad);
    await expect(verified).toBeDisabled();
    await expect(submit).toBeDisabled();
    expect(writes).toBe(0);
    await draw(operatorPad, 0.74);
    await film?.show(operatorPad);
    await verified.check();
    await expect(submit).toBeEnabled();
    await film?.show(verified.locator('..'));
    await click(button(operatorPad, 'Clear drawing'), film);
    await expect(verified).not.toBeChecked();
    await film?.show(verified.locator('..'));
    await expect(submit).toBeDisabled();
    await expect(trainerPad.locator('polyline')).toHaveCount(1);
    await expect(operatorPad.locator('polyline')).toHaveCount(0);
    await draw(operatorPad, 0.68);
    await film?.show(operatorPad);
    await verified.check();
    await film?.show(verified.locator('..'));
    await click(submit, film);
    await expect(visit).toContainText('Both signatures received');
    await film?.show(visit.getByText(/Both signatures received/));
    await expect(visit).not.toContainText(privateText);
    expect(await screen.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
    expect(writes).toBe(1);
    expect(state.saved).toHaveLength(0);
    expect(state.writes).toEqual(['/lean/skills-pair']);
    film?.chapter('Save the assessment');
    await click(button(dialog, 'Check phone'), film);
    await expect(image).toHaveCount(0);
    await expect(dialog).toContainText('Both signatures received');
    await film?.show(dialog.getByText(/Both signatures received/));
    const record = button(dialog, 'Record assessment');
    await expect(record).toBeDisabled();
    const confirmed = dialog.getByRole('checkbox', { name: /I verified this evidence/ });
    await confirmed.check();
    await film?.show(confirmed.locator('..'));
    await click(record, film);
    await expect(dialog).toHaveCount(0);
    expect(state.writes).toEqual(['/lean/skills-pair', '/lean/skills-upload', '/lean/assess']);
    expect(state.saved).toHaveLength(1);
    expect(state.saved[0].assessment).toMatchObject({
      evidence: note,
      trainer: 'Private provider',
      level: 3,
      assessed_on: today,
      expires_on: expiry,
      certificate: state.upload!.file,
    });
    await click(page.getByRole('button', { name: /Meets target/ }), film);
    const trainerMark = page.getByRole('img', { name: 'Signature of ' + trainer });
    const employeeMark = page.getByRole('img', { name: 'Signature of ' + target.employee });
    await expect(trainerMark).toBeVisible();
    await expect(employeeMark).toBeVisible();
    await film?.show(trainerMark);
    await film?.show(employeeMark);
    await expect(page.getByText(note, { exact: true })).toHaveCount(1);
    await denied();
    expect(errors).toEqual([]);
  } finally {
    await device.close();
  }
}

if (process.env.COMPANION_SKILLS_HANDOFF === '1') {
  test('Skills witness · both people draw on a private phone and reopen one assessment @skills-walkthrough', async ({
    page,
    browser,
  }) => {
    await signOnDevice(page, browser, 390);
  });
  test('Skills witness · both people draw on a private tablet and reopen one assessment @skills-walkthrough', async ({
    page,
    browser,
  }) => {
    await signOnDevice(page, browser, 820);
  });
}
