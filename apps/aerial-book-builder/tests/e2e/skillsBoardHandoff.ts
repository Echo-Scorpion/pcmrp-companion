import { expect, type Browser, type Locator } from '@playwright/test';
import jsQR from 'jsqr';
import type { SkillsMatrixEdition } from '../../src/service/generated/types.gen';
import { button } from './guideMovie';
import { practiceSite } from './skillsPracticeSite';

const posted = 'https://matrices.example/posted/';
const staff = 'https://training.example/training/';
const contract = 'companion-v1';
const evidence = 'Independently checked two clips against the fixture.';
const employee = 'Eli Sample';

async function readDisplayedCode(code: Locator) {
  const snapshot = await code.screenshot();
  const { pixels, width, height } = await code.evaluate(async (_element, bytes) => {
    const bitmap = await createImageBitmap(
      new Blob([Uint8Array.from(bytes)], { type: 'image/png' }),
    );
    const { width, height } = bitmap;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return { width, height, pixels: Array.from(context.getImageData(0, 0, width, height).data) };
  }, Array.from(snapshot));
  const scan = jsQR(Uint8ClampedArray.from(pixels), width, height);
  if (!scan || !/^https:\/\/matrices\.example\/posted\/#matrix=[A-F0-9]{32}$/.test(scan.data))
    throw Error('The displayed live matrix QR code is unreadable or unexpected.');
  return scan.data;
}

export async function verifyBoardHandoff(
  browser: Browser,
  area: Locator,
  edition: SkillsMatrixEdition,
  share: { active: boolean },
  state: { level: number },
) {
  const matrix = edition.definition;
  expect(matrix.employees).toEqual(['E-18', 'E-19']);
  expect(matrix.display).toBe('percent');
  const subject = matrix.skills[0];
  expect(subject).toMatchObject({ skill: 'Inspect clip', skill_id: 'GAUGE', level: 3 });
  const qr = area.locator('.lean-preview').getByRole('img', { name: 'Live matrix QR code' });
  const address = await readDisplayedCode(qr);
  const token = new URL(address).hash.slice('#matrix='.length);
  // Serve only our two built bundles. The synthetic phone shares no staff or desktop session.
  const publicSite = await practiceSite('posted-web');
  const staffSite = await practiceSite('training-web');
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'block',
  });
  try {
    const screen = await phone.newPage();
    const errors: string[] = [];
    screen.on('pageerror', (error) => errors.push(error.message));
    let supervisor = false;
    let writes = 0;
    let denied = 0;
    const visit = '8'.repeat(64);
    const trainer = edition.supervisor_name;
    if (!trainer) throw Error('The practice matrix has no trainer.');
    const credentials = () => ({
      actor_sid: supervisor ? matrix.supervisor_sid : 'S-1-5-21-1-2-3-1244',
      instance_id: '84cefec0-7858-40d5-9e81-ca6a32fed599',
    });
    await phone.route('**/*', async (route) => {
      const request = route.request();
      const url = request.url();
      const site = url.startsWith(posted) ? posted : url.startsWith(staff) ? staff : null;
      const unexpected = () => {
        errors.push('Unexpected request outside the two practice sites');
        return route.abort();
      };
      if (!site) return unexpected();
      const part = url.slice(site.length);
      const headers = await request.allHeaders();
      if (request.method() === 'GET') {
        const asset = (site === posted ? publicSite : staffSite)(part);
        if (!asset) return unexpected();
        if (!part) expect(headers.referer).toBeUndefined();
        return route.fulfill(asset);
      }
      if (request.method() !== 'POST') return unexpected();
      const body = request.postDataJSON();
      expect(headers['x-pcmrp-contract']).toBe(contract);
      if (site === posted) {
        if (part !== 'api/matrix') return unexpected();
        expect(headers.referer).toBeUndefined();
        expect(headers.authorization).toBeUndefined();
        expect(headers.cookie).toBeUndefined();
        expect(headers['x-companion-session']).toBeUndefined();
        expect(headers['x-pcmrp-command-id']).toBeUndefined();
        expect(body).toEqual({ token });
        if (!share.active) return route.fulfill({ status: 404, json: { error: 'not_found' } });
        return route.fulfill({
          json: {
            name: matrix.name,
            version: edition.version,
            checked_at: edition.recorded_at,
            levels: matrix.levels,
            display: matrix.display ?? 'numbers',
            training_origin: new URL(staff).origin,
            subjects: [
              { name: subject.skill, level: subject.level, minimum: subject.minimum ?? 2 },
            ],
            people: [
              {
                name: 'ES · 01',
                index: 0,
                cells: [
                  { level: state.level, state: state.level >= subject.level ? 'current' : 'below' },
                ],
              },
              { name: 'RS · 02', index: 1, cells: [{ level: null, state: 'unassigned' }] },
            ],
          },
        });
      }
      expect(headers.origin).toBe(new URL(staff).origin);
      const envelope = { contract, context: credentials() };
      if (part === 'api/session') {
        expect(body).toEqual({});
        return route.fulfill({ json: envelope });
      }
      const scope = { expected_context: credentials(), token, member: 0, subject: 0 };
      expect(body).toMatchObject(scope);
      if (!supervisor || !share.active) {
        denied++;
        return route.fulfill({ status: 403, json: { error: 'forbidden' } });
      }
      if (part === 'api/witness') {
        expect(body).toEqual(scope);
        return route.fulfill({
          json: {
            ...envelope,
            employee,
            trainer,
            name: matrix.name,
            skill: subject.skill,
            levels: matrix.levels,
            target: subject.level,
            date: '2026-12-25',
            procedure_id: null,
            procedure_revision: null,
            visit,
          },
        });
      }
      if (part !== 'api/signoff') return unexpected();
      expect(headers['x-pcmrp-command-id']).toBeTruthy();
      expect(body).toEqual({
        ...scope,
        visit,
        level: subject.level,
        trainer,
        operator: employee,
        evidence,
        confirmed: true,
      });
      writes++;
      state.level = body.level;
      return route.fulfill({
        json: { ...envelope, outcome: 'assessed', reference: 'E-18/GAUGE', revision: '4' },
      });
    });

    const privateText =
      /Eli Sample|Robin Sample|Sam Supervisor|Independently checked|E-18|E-19|S-1-5-/;
    async function scan() {
      await screen.goto(address);
      await expect(screen.getByRole('heading', { name: matrix.name })).toBeVisible();
      await expect(screen).toHaveURL(posted);
      await expect(screen.locator('body')).not.toContainText(privateText);
      expect(await screen.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
      );
    }
    async function openSignoff() {
      await screen.getByRole('button', { name: /ES · 01.*Inspect clip.*Level 1/ }).click();
      const link = screen.getByRole('link', { name: 'Trainer sign-off' });
      await expect(link).toHaveAttribute('href', staff + '#witness=' + token + '.0.0');
      await link.click();
      await expect(screen).toHaveURL(staff);
    }
    await scan();
    await expect(screen.getByText('0 of 2 ready')).toBeVisible();
    await expect(
      screen.getByRole('button', { name: /ES · 01.*Inspect clip.*Level 1/ }),
    ).toContainText('25%');
    await screen.getByRole('button', { name: /RS · 02.*Inspect clip/ }).click();
    await expect(screen.getByText('Ask a supervisor to set a target in Skills.')).toBeVisible();
    await expect(screen.getByRole('link', { name: 'Trainer sign-off' })).toHaveCount(0);
    await button(screen, 'Close details').click();
    await openSignoff();
    await expect(screen.locator('body')).toContainText('This observation is unavailable.');
    await expect(screen.locator('body')).not.toContainText(privateText);
    expect(denied).toBeGreaterThan(0);
    expect(writes).toBe(0);
    supervisor = true;
    await scan();
    await openSignoff();
    await expect(screen.getByRole('heading', { name: subject.skill })).toBeVisible();
    const save = button(screen, 'Record observation');
    await screen.getByLabel('Level demonstrated').selectOption('3');
    await screen.getByLabel('What did you observe?').fill(evidence);
    await screen.getByLabel('Operator signature').fill(employee);
    await screen.getByLabel('Trainer signature').fill('Other Trainer');
    await screen.getByLabel('We both reviewed this observation.').check();
    await expect(save).toBeDisabled();
    await screen.getByLabel('Trainer signature').fill(trainer);
    await screen.getByLabel('We both reviewed this observation.').check();
    await save.click();
    await expect(screen.getByText('Observation recorded.')).toBeVisible();
    await expect(screen.locator('body')).not.toContainText(privateText);
    expect(writes).toBe(1);
    expect(await screen.evaluate(() => sessionStorage.length + localStorage.length)).toBe(0);
    await scan();
    await expect(screen.getByText('1 of 2 ready')).toBeVisible();
    const ready = screen.getByRole('button', { name: /ES · 01.*Ready.*Level 3/ });
    await expect(ready).toBeVisible();
    await expect(ready).toContainText('75%');
    await button(area, 'Refresh coverage').click();
    await expect(area.getByText('1 of 2 expectations met')).toBeVisible();
    await button(area, 'Revoke live link').click();
    await area.getByLabel('I want to remove access now.').check();
    await button(area, 'Stop sharing').click();
    await expect(area.getByText('The live link has been revoked.')).toBeVisible();
    await button(screen, 'Refresh').click();
    await expect(screen.locator('body')).toContainText('This board is no longer available.');
    await expect(screen.getByText('ES · 01')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await phone.close();
  }
}
