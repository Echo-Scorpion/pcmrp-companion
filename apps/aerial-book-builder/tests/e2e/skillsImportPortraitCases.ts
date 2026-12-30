import { expect, test, type Locator, type Page } from '@playwright/test';
import type { SkillsPersonChange } from '../../src/service/skillsClient';
import { button, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';
import { skillsSignedFixture } from './skillsSignedFixture';

const team = [
  'Employee ID,Name,Station,Shift,Clock number,Department,Tags',
  '001,Alex Sample,Bay 1,Day,0007,Assembly,Prep|Lift',
  '1,Alex Sample,Bay 2,Night,0008,Stores,Prep',
  'E.3,Casey Sample,Bay 3,Day,0009,Review,',
].join('\n');
const field = (where: Locator, name: string) => where.getByLabel(name, { exact: true });
const pastedPeople = (area: Locator) =>
  area.getByRole('textbox', { name: 'Paste people', exact: true });
const preview = (area: Locator) => area.getByRole('table', { name: 'New training records' });
const picker = (area: Locator) => field(area, 'Choose employee photos');
const row = (area: Locator, id: string) =>
  preview(area)
    .getByRole('row')
    .filter({ has: area.page().getByText(id, { exact: true }) });

async function openPeople(page: Page, layout: 'side' | 'top' = 'side') {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const menu = page.getByRole('navigation', { name: 'Workflows' });
  await expect(menu).toHaveAttribute(
    'data-navigation',
    layout === 'top' ? 'top' : /^(side|drawer)$/,
  );
  if (layout === 'top') await nav(page, 'Production').click();
  else if (
    (await menu.getAttribute('data-navigation')) === 'drawer' &&
    !(await nav(page, 'Skills').isVisible())
  )
    await nav(page, 'Open side menu').click();
  await nav(page, 'Skills').press('Enter');
  const area = page.locator('.lean-area');
  await button(area, 'People').click();
  await expect(button(area, 'Import people')).toBeVisible();
  return area;
}

async function paste(area: Locator, text: string) {
  await button(area, 'Import people').click();
  await pastedPeople(area).fill(text);
  await button(area, 'Preview people').click();
  await expect(preview(area)).toBeVisible();
}

// Synthetic solid colors distinguish equal names and swapped IDs without a camera or disk.
async function colors(page: Page) {
  const [red, blue] = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 12;
    canvas.height = 8;
    const ctx = canvas.getContext('2d')!;
    const paint = (color: string, mime: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 12, 8);
      return canvas.toDataURL(mime).split(',')[1];
    };
    return [paint('#ee1818', 'image/png'), paint('#1822ee', 'image/jpeg')];
  });
  return {
    red: { name: '001.PNG', mimeType: 'image/png', buffer: Buffer.from(red, 'base64') },
    blue: { name: '1.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(blue, 'base64') },
  };
}

async function colorOf(image: Locator) {
  await expect(image).toBeVisible();
  return image.evaluate(async (node) => {
    if (!(node instanceof HTMLImageElement)) throw new Error('Expected an employee portrait');
    await node.decode();
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.drawImage(node, 0, 0);
    const [red, , blue] = ctx.getImageData(0, 0, 1, 1).data;
    return red - blue > 100 ? 'red' : blue - red > 100 ? 'blue' : 'other';
  });
}

async function peopleFixture(
  page: Page,
  outcome: 'normal' | 'conflict' | 'lost' | 'delayed' = 'normal',
) {
  const requests: { id?: string; people: SkillsPersonChange[] }[] = [];
  const reads: { employee_id: string; version: string }[] = [];
  let stored: SkillsPersonChange[] = [];
  let recheckFailed = false;
  await pilotFor(page, ['skills']);
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    const { expected_context: context, ...query } = JSON.parse(raw);
    const ok = (values: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, ...values },
    });
    const stale = { status: 409, data: { error: 'stale_lean' } };
    if (path === '/lean/skills') return ok({ today: '2026-12-25', items: [], next_offset: null });
    if (path === '/lean/skills-mine')
      return ok({ today: '2026-12-25', targets: [], assignments: [], linked: false });
    if (
      path === '/lean/skills-roster' &&
      outcome === 'delayed' &&
      stored.length &&
      !recheckFailed
    ) {
      recheckFailed = true;
      return { status: 503, data: { error: 'offline' } };
    }
    if (path === '/lean/skills-roster')
      return ok({
        accounts: [],
        people: stored.map((person) => ({
          employee_id: person.employee_id,
          employee: person.employee,
          station: person.station,
          shift: person.shift,
          account_sid: null,
          version: '1',
          active_access: false,
          archived: false,
          details: person.details,
          has_photo: !!person.photo,
        })),
      });
    if (path === '/lean/skills-people') {
      requests.push({ id, people: query.people });
      if (outcome === 'lost') {
        if (requests.length === 1) {
          stored = query.people;
          return { status: 503, data: { error: 'unavailable' } };
        }
        if (!id || id !== requests[0].id || JSON.stringify(query.people) !== JSON.stringify(stored))
          return stale;
      } else {
        if ((outcome === 'conflict' || outcome === 'delayed') && requests.length === 1) {
          stored = [{ ...query.people[1], employee: 'Other team', photo: undefined }];
          return stale;
        }
        if (
          stored.some((person) =>
            query.people.some((p: SkillsPersonChange) => p.employee_id === person.employee_id),
          )
        )
          return stale;
        stored = [...stored, ...query.people];
      }
      return ok({
        outcome: 'saved',
        revision: '1',
        reference: stored.length + ' training record(s)',
      });
    }
    if (path === '/lean/skills-file') {
      reads.push({ ...query, employee_id: query.employee_id, version: query.version });
      const person = stored.find((p) => p.employee_id === query.employee_id);
      if (!person?.photo || query.version !== '1' || query.skill_id) return stale;
      return ok({ ...query, skill_id: null, photo: person.photo });
    }
    throw new Error('Unexpected employee import route ' + path);
  });
  return { area: await openPeople(page), requests, reads };
}

test('Skills people · review local ID matches, save one batch and reopen only the chosen portraits @unattended', async ({
  page,
}) => {
  const { area, requests, reads } = await peopleFixture(page);
  await page.setViewportSize({ width: 850, height: 650 });
  await button(area, 'Import people').click();
  await field(area, 'Choose a CSV or tab-separated file').setInputFiles({
    name: 'team.tsv',
    mimeType: 'text/tab-separated-values',
    buffer: Buffer.from(team.replaceAll(',', '\t')),
  });
  await expect(pastedPeople(area)).toHaveValue(team.replaceAll(',', '\t'));
  await button(area, 'Preview people').click();
  await expect(area.getByText(/list and resized photos must fit in 256 KB/)).toBeVisible();
  const { red, blue } = await colors(page);
  await picker(area).setInputFiles([blue, red]);
  const one = row(area, '001');
  const two = row(area, '1');
  await expect(one).toContainText('001.PNG');
  await expect(two).toContainText('1.jpg');
  expect(await colorOf(one.locator('img'))).toBe('red');
  expect(await colorOf(two.locator('img'))).toBe('blue');
  await expect(row(area, 'E.3').locator('img')).toHaveCount(0);
  await button(one, 'Remove photo for 001').press('Enter');
  await expect(picker(area)).toBeFocused();
  await expect(one.locator('img')).toHaveCount(0);
  await expect(two.locator('img')).toHaveCount(1);
  await picker(area).setInputFiles(red);
  const caption = field(one, 'Describe photo for 001');
  await caption.fill(' ');
  await expect(caption).toHaveAttribute('aria-invalid', 'true');
  await expect(button(area, 'Save 3 records')).toBeDisabled();
  await caption.fill('Alex at Bay 1');
  await expect(caption).toHaveAttribute('aria-invalid', 'false');
  await expect(button(area, 'Save 3 records')).toBeEnabled();
  expect(await area.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const images = await preview(area)
    .locator('img')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('src')?.split(',')[1]));
  expect(requests).toEqual([]);
  expect(reads).toEqual([]);
  await button(area, 'Save 3 records').press('Enter');
  await expect(
    area.getByText('3 training records added. Link a sign-in to assign courses.'),
  ).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].id).toBeTruthy();
  const records = requests[0].people;
  expect(
    records.map((r) => [r.employee_id, r.details?.clock_number, r.account_sid, r.expected_version]),
  ).toEqual([
    ['001', '0007', null, '0'],
    ['1', '0008', null, '0'],
    ['E.3', '0009', null, '0'],
  ]);
  expect(records[0].details?.tags).toEqual(['Prep', 'Lift']);
  expect(records[0].photo).toEqual({ mime: 'image/jpeg', alt: 'Alex at Bay 1', data: images[0] });
  expect(records[1].photo).toEqual({ mime: 'image/jpeg', alt: 'Alex Sample', data: images[1] });
  expect(records[2]).not.toHaveProperty('photo');
  expect(JSON.stringify(records)).not.toMatch(/001\.PNG|1\.jpg|fileName/);
  const saved = button(area, 'View photo of Alex Sample · 001');
  await expect(saved).toBeVisible();
  await expect(button(area, 'View photo of Casey Sample · E.3')).toHaveCount(0);
  expect(reads).toEqual([]);
  await saved.click();
  expect(await colorOf(area.getByRole('img', { name: 'Alex at Bay 1' }))).toBe('red');
  await button(area, 'Hide photo of Alex Sample · 001').click();
  await button(area, 'View photo of Alex Sample · 1').click();
  expect(await colorOf(area.getByRole('img', { name: 'Alex Sample', exact: true }))).toBe('blue');
  expect(reads).toEqual([
    { employee_id: '001', version: '1' },
    { employee_id: '1', version: '1' },
  ]);
});

test('Skills people · rejected files stay out of a reviewed batch and a conflict preserves the preview @unattended', async ({
  page,
}) => {
  const { area, requests } = await peopleFixture(page, 'conflict');
  await paste(area, team);
  const { red, blue } = await colors(page);
  await picker(area).setInputFiles(red);
  await expect(row(area, '001').locator('img')).toHaveCount(1);
  const save = button(area, 'Save 3 records');
  for (const [files, problem] of [
    [[blue, { ...red, name: '1.png' }], /one photo/i],
    [[blue, { ...red, name: '0007.png' }], /employee ID 0007/],
    [[{ ...red, name: '1.png', buffer: Buffer.from('invalid') }], /PNG or JPEG/],
    [[{ ...red, name: '1.svg', mimeType: 'image/svg+xml' }], /PNG or JPEG/],
    [[red], /Remove the current photo for 001/],
  ] as const) {
    await picker(area).setInputFiles([...files]);
    await expect(area.getByRole('alert').filter({ hasText: problem })).toBeVisible();
    await expect(area.getByText('No photos from this selection were added.')).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(row(area, '1').locator('img')).toHaveCount(0);
    await expect(row(area, '001').locator('img')).toHaveCount(1);
    expect(requests).toEqual([]);
    await button(area, 'Discard rejected files').click();
  }
  await picker(area).setInputFiles(blue);
  await expect(row(area, '1').locator('img')).toHaveCount(1);
  await button(area, 'Remove all photos').click();
  await expect(preview(area).locator('img')).toHaveCount(0);
  await expect(save).toBeEnabled();
  await picker(area).setInputFiles([red, blue]);
  await expect(preview(area).locator('img')).toHaveCount(2);
  await save.click();
  await expect(area.getByText(/1 already exists/)).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(preview(area).locator('img')).toHaveCount(2);
  expect(requests).toHaveLength(1);
  await button(area, 'Skip 1 in this import').click();
  await expect(row(area, '1')).toHaveCount(0);
  await expect(row(area, '001').locator('img')).toHaveCount(1);
  await expect(area.getByText('Rows with photos · 1 of 2')).toBeVisible();
  expect(requests).toHaveLength(1);
  await button(area, 'Save 2 records').click();
  const roster = area.getByRole('table', { name: 'People in Skills' });
  await expect(roster).toContainText('Other team');
  await expect(button(area, 'View photo of Alex Sample · 001')).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[1].id).not.toEqual(requests[0].id);
  expect(requests[1].people).toEqual([requests[0].people[0], requests[0].people[2]]);
  await button(area, 'Import people').click();
  await expect(pastedPeople(area)).toHaveValue('');
  await expect(area.locator('img')).toHaveCount(0);
});

test('Skills people · a failed ID recheck keeps a batch on hold until the roster comes back @unattended', async ({
  page,
}) => {
  const { area, requests } = await peopleFixture(page, 'delayed');
  await paste(area, team);
  const { red, blue } = await colors(page);
  await picker(area).setInputFiles([red, blue]);
  const save = button(area, 'Save 3 records');
  await expect(preview(area).locator('img')).toHaveCount(2);
  await save.click();
  await expect(button(area, 'Retry')).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(preview(area).locator('img')).toHaveCount(2);
  await button(area, 'Retry').click();
  await button(area, 'Skip 1 in this import').click();
  await button(area, 'Remove all photos').click();
  await expect(row(area, '1')).toHaveCount(0);
  await expect(preview(area).locator('img')).toHaveCount(0);
  await expect(button(area, 'Save 2 records')).toBeEnabled();
  await button(area, 'Cancel').click();
  await expect(area.getByRole('table', { name: 'People in Skills' })).toContainText('Other team');
  await button(area, 'Import people').click();
  await expect(pastedPeople(area)).toHaveValue('');
  expect(requests).toHaveLength(1);
});

test('Skills people · a verified lost reply returns to the roster and retries the exact portraits once @unattended', async ({
  page,
}) => {
  const { area, requests } = await peopleFixture(page, 'lost');
  await paste(area, team);
  const { red, blue } = await colors(page);
  await picker(area).setInputFiles([red, blue]);
  await expect(preview(area).locator('img')).toHaveCount(2);
  await button(area, 'Save 3 records').click();
  await button(area, 'Verify original save').click();
  await button(area, 'Continue').click();
  await button(area, 'People').click();
  await expect(button(area, 'Import people')).toBeVisible();
  await expect(pastedPeople(area)).toHaveCount(0);
  await expect(button(area, 'View photo of Alex Sample · 001')).toBeVisible();
  await expect(button(area, 'View photo of Alex Sample · 1')).toBeVisible();
  await expect(
    area.getByRole('table', { name: 'People in Skills' }).locator('tbody tr'),
  ).toHaveCount(3);
  expect(requests).toHaveLength(2);
  expect(requests[0].id).toBeTruthy();
  expect(requests[1]).toEqual(requests[0]);
  await button(area, 'Import people').click();
  await expect(pastedPeople(area)).toHaveValue('');
});

test('Skills people · Tab reaches Save before a full table of photo controls @unattended', async ({
  page,
}) => {
  const { area, requests } = await peopleFixture(page);
  const records = Array.from(
    { length: 100 },
    (_, i) => String(i + 1) + ',Name ' + i + ',Bay 1,Day',
  );
  await paste(area, records.join('\n'));
  const { blue } = await colors(page);
  await picker(area).setInputFiles([blue, { ...blue, name: '100.jpg' }]);
  await expect(preview(area).locator('img')).toHaveCount(2);
  await picker(area).focus();
  await page.keyboard.press('Tab');
  await expect(button(area, 'Remove all photos')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button(area, 'Save 100 records')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button(area, 'Cancel')).toBeFocused();
  expect(requests).toHaveLength(0);
});

test('Skills people · replacing a list clears old photos even on failure and never follows a photo column @unattended', async ({
  page,
}) => {
  const attempts: string[] = [];
  const photoUrl = 'https://portraits.invalid/001.jpg';
  await page.route('https://portraits.invalid/**', (route) => {
    attempts.push(route.request().url());
    return route.abort();
  });
  const { area, requests, reads } = await peopleFixture(page);
  const { red, blue } = await colors(page);
  const spreadsheet = field(area, 'Choose a CSV or tab-separated file');
  const replace = (buffer: Buffer) =>
    spreadsheet.setInputFiles({ name: 'team.csv', mimeType: 'text/csv', buffer });
  await paste(area, team);
  await picker(area).setInputFiles(red);
  expect(await colorOf(row(area, '001').locator('img'))).toBe('red');

  // A failed replacement keeps the editable text, but never restores a prior match.
  await replace(Buffer.alloc(262_145, 65));
  await expect(area.getByRole('alert')).toContainText('Choose a file smaller than 256 KB.');
  await expect(preview(area)).toHaveCount(0);
  await expect(pastedPeople(area)).toHaveValue(team);
  await button(area, 'Preview people').click();
  await expect(row(area, '001')).toBeVisible();
  await expect(preview(area).locator('img')).toHaveCount(0);

  const invalid = 'Employee ID,Name,Station,Shift,Photo\n001,River Sample,Bay 7,Day,' + photoUrl;
  await replace(Buffer.from(invalid));
  await expect(pastedPeople(area)).toHaveValue(invalid);
  await button(area, 'Preview people').click();
  await expect(area.getByRole('alert')).toContainText('Check row 1.');
  await expect(preview(area)).toHaveCount(0);

  const replacement = 'Employee ID,Name,Station,Shift\n001,River Sample,Bay 7,Day';
  await replace(Buffer.from(replacement));
  await expect(pastedPeople(area)).toHaveValue(replacement);
  await button(area, 'Preview people').click();
  await expect(row(area, '001')).toContainText('River Sample');
  await expect(preview(area).locator('img')).toHaveCount(0);
  await picker(area).setInputFiles({ ...blue, name: '001.jpg' });
  expect(await colorOf(row(area, '001').locator('img'))).toBe('blue');
  expect(requests).toEqual([]);
  expect(reads).toEqual([]);
  await button(area, 'Save 1 record').click();
  await expect(
    area.getByText('1 training record added. Link a sign-in to assign courses.'),
  ).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].people).toHaveLength(1);
  expect(requests[0].people[0]).toMatchObject({
    employee_id: '001',
    employee: 'River Sample',
    photo: { alt: 'River Sample', mime: 'image/jpeg' },
  });
  await button(area, 'View photo of River Sample · 001').click();
  expect(await colorOf(area.getByRole('img', { name: 'River Sample', exact: true }))).toBe('blue');
  expect(attempts).toEqual([]);
});

test('Skills people · editing or cancelling during a local read cannot move a photo to a reused ID @unattended', async ({
  page,
}) => {
  const { area, requests } = await peopleFixture(page);
  const { red } = await colors(page);
  const next = 'Employee ID,Name,Station,Shift\n001,Other Sample,Bay 6,Night';
  for (const cancel of [false, true]) {
    await paste(area, team);
    await picker(area).setInputFiles(red);
    await expect(row(area, '001').locator('img')).toHaveCount(1);
    // Editing even an unrelated cell discards all existing associations.
    await pastedPeople(area).fill(team.replace('Stores', 'Workshop'));
    await expect(preview(area)).toHaveCount(0);
    await button(area, 'Preview people').click();
    await expect(preview(area).locator('img')).toHaveCount(0);
    await page.evaluate(() => {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = async function (this: File) {
        File.prototype.arrayBuffer = read;
        const bytes = await read.call(this);
        await new Promise<void>((resume) => {
          window.addEventListener('release-portrait', () => resume(), { once: true });
          document.documentElement.dataset.heldPortrait = 'yes';
        });
        return bytes;
      };
    });
    await picker(area).setInputFiles(red);
    await expect(page.locator('html')).toHaveAttribute('data-held-portrait', 'yes');
    await expect(button(area, 'Save 3 records')).toBeDisabled();
    if (cancel) {
      await button(area, 'Cancel').click();
      await paste(area, next);
    } else {
      await pastedPeople(area).fill(next);
      await button(area, 'Preview people').click();
    }
    await expect(row(area, '001')).toContainText('Other Sample');
    await page.evaluate(async () => {
      delete document.documentElement.dataset.heldPortrait;
      window.dispatchEvent(new Event('release-portrait'));
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
    await expect(preview(area).locator('img')).toHaveCount(0);
    await expect(button(area, 'Save 1 record')).toBeEnabled();
    expect(requests).toEqual([]);
    if (!cancel) await button(area, 'Cancel').click();
  }
  await button(area, 'Save 1 record').click();
  await expect(button(area, 'Import people')).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].people).toEqual([
    {
      employee_id: '001',
      employee: 'Other Sample',
      station: 'Bay 6',
      shift: 'Night',
      account_sid: null,
      archived: false,
      expected_version: '0',
    },
  ]);
});

// This project already uses the signed, disposable PostgreSQL fixture for Skills.
const python = process.env.COMPANION_SKILLS_PYTHON;
if (python) {
  test('Skills people · a signed portrait batch survives reopening and a conflicting second row rolls back the first @skills-walkthrough', async ({
    page,
    context,
  }) => {
    const service = await skillsSignedFixture(python);
    try {
      await service.attach(page, 'supervisor', 'side');
      const first = await openPeople(page);
      const other = await context.newPage();
      await service.attach(other, 'supervisor', 'side');
      const second = await openPeople(other);
      const { red, blue } = await colors(page);
      await paste(first, 'P-758-A,Aster Sample,Bay 1,Day\nP-758-B,Birch Sample,Bay 2,Night');
      await picker(first).setInputFiles([
        { ...blue, name: 'P-758-B.jpg' },
        { ...red, name: 'P-758-A.png' },
      ]);
      await expect(preview(first).locator('img')).toHaveCount(2);
      // The same supervisor previews competing lists in two tabs before either is saved.
      await paste(second, 'P-758-C,Clover Sample,Bay 3,Day\nP-758-B,Other Sample,Bay 4,Day');
      await picker(second).setInputFiles({ ...blue, name: 'P-758-C.jpg' });
      await expect(row(second, 'P-758-C').locator('img')).toHaveCount(1);
      await button(first, 'Save 2 records').click();
      await expect(button(first, 'View photo of Aster Sample · P-758-A')).toBeVisible();
      await button(second, 'Save 2 records').click();
      await expect(second.getByText(/P-758-B already exists/)).toBeVisible();
      await expect(button(second, 'Save 2 records')).toBeDisabled();
      await expect(row(second, 'P-758-C').locator('img')).toHaveCount(1);
      const fresh = await context.newPage();
      await service.attach(fresh, 'supervisor', 'top');
      const reopened = await openPeople(fresh, 'top');
      await expect(button(reopened, 'View photo of Birch Sample · P-758-B')).toBeVisible();
      const roster = reopened.getByRole('table', { name: 'People in Skills' });
      await expect(roster).not.toContainText('P-758-C');
      await expect(roster).not.toContainText('Clover Sample');
      await expect(roster).not.toContainText('Other Sample');
      for (const [name, id, color] of [
        ['Aster Sample', 'P-758-A', 'red'],
        ['Birch Sample', 'P-758-B', 'blue'],
      ]) {
        await button(reopened, 'View photo of ' + name + ' · ' + id).click();
        expect(await colorOf(reopened.getByRole('img', { name, exact: true }))).toBe(color);
        await button(reopened, 'Hide photo of ' + name + ' · ' + id).click();
      }

      await button(second, 'Skip P-758-B in this import').click();
      await button(second, 'Save 1 record').click();
      await expect(button(second, 'View photo of Clover Sample · P-758-C')).toBeVisible();
      await button(reopened, 'Refresh').click();
      await expect(button(reopened, 'View photo of Clover Sample · P-758-C')).toBeVisible();
      await expect(roster).not.toContainText('Other Sample');
      await expect(button(reopened, 'View photo of Birch Sample · P-758-B')).toBeVisible();

      await paste(reopened, 'P-758-D,Daisy Sample,Bay 7,Day');
      await picker(reopened).setInputFiles({ ...red, name: 'P-758-D.png' });
      await expect(preview(reopened).getByRole('img', { name: 'Daisy Sample' })).toBeVisible();
      await service.revoke();
      await button(reopened, 'Save 1 record').click();
      await expect(fresh.getByText(/Access changed. This view has been cleared/)).toBeVisible();
      await expect(preview(reopened)).toHaveCount(0);
      await expect(fresh.getByRole('img', { name: 'Daisy Sample' })).toHaveCount(0);
      await expect(fresh.getByText('P-758-D.png')).toHaveCount(0);
    } finally {
      await service.close();
    }
  });
}
