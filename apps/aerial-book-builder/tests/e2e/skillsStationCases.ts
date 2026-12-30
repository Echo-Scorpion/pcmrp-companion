import { expect, test, type Page, type TestInfo, type Browser } from '@playwright/test';
import type { SkillsAssignment } from '../../src/service/skillsClient';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

test('Training station · offer a separate link for one learner and reject a stale copy @unattended', async ({
  page,
}, info) => {
  await personalLink(page, info);
});

if (process.env.COMPANION_SKILLS_HANDOFF === '1') {
  test('Skills handoff · follow the copied personal link, submit one signed activity and block revoked access @skills-walkthrough', async ({
    page,
    browser,
  }, info) => {
    await personalLink(page, info, browser);
  });
}

// Keep the filmed dates in step with the service's private course and station
// lifetimes, including when the recording browser uses a fixed practice date.
function expiry(page: Page, days: 14 | 30) {
  return page.evaluate((count) => {
    const limit = new Date();
    limit.setUTCDate(limit.getUTCDate() + count);
    return limit.toISOString();
  }, days);
}

export async function courseLinkPractice(page: Page) {
  await pilotFor(page, ['skills']);
  const base = leanGuideHandler();
  const key = 'B'.repeat(32);
  const grid = [
    '11111110111001110001101111111',
    '10000010010100010110101000001',
    '10111010101011000001001011101',
    '10111010011000011101101011101',
    '10111010011000011110001011101',
    '10000010100011101101001000001',
    '11111110101010101010101111111',
    '00000000000001000110000000000',
    '10100011001001011000100100101',
    '10011100011010001011101010010',
    '01100111101101101100011000011',
    '00110100100010111001111111111',
    '00100111011101100001100011101',
    '10101101111111100110111001111',
    '01010010001000010001001011010',
    '00110000101101000101100110110',
    '00001010110111011110001000010',
    '00010101011110001101011111111',
    '11111011101001101001100110011',
    '00000001001100111111001010111',
    '11010011011101100100111110101',
    '00000000110011100011100010100',
    '11111110110110010110101011000',
    '10000010011001000011100010000',
    '10111010010101011000111110001',
    '10111010001100001001001011110',
    '10111010110011001111111000011',
    '10000010001101011001011111001',
    '11111110111110001110000011111',
  ];
  const assignment: SkillsAssignment = {
    employee_id: 'EE-10',
    employee: 'Sample Learner',
    station: 'Bench',
    shift: 'Day',
    archived: false,
    code: '112233AABBCC',
    version: '1',
    course_id: 'QA',
    title: 'Gauge check',
    revision: '2',
    due_on: null,
    planned_on: null,
    assigned_at: '2026-12-22',
    updated_at: '2026-12-24',
    done: 0,
    waiting: 0,
    total: 1,
    locked: 0,
    cancelled: false,
    skill_ids: ['GAUGE'],
  };
  const subject = 'PERSONAL/' + assignment.code;
  const expiresAt = await expiry(page, 14);
  let version = 0;
  let active = false;
  let blocked = false;
  const actions: string[] = [];
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const { expected_context: context, ...input } = JSON.parse(raw);
    const reply = (values: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, ...values },
    });
    if (path === '/lean/skills-mine')
      return reply({ today: '2026-12-25', assignments: [], targets: [], linked: false });
    if (path === '/lean/skills-queue' || path === '/lean/skills-slips') {
      const assignments = [assignment];
      if (path === '/lean/skills-slips') {
        expect(input.codes).toEqual(['112233AABBCC']);
        return reply({ slips: assignments.map((assignment) => ({ assignment, qr: grid })) });
      }
      return reply({ today: '2026-12-25', assignments });
    }
    if (path === '/lean/skills-passes') {
      expect(input.subjects).toEqual([subject]);
      return reply({
        origin: 'https://staff.example',
        items: [
          {
            subject,
            version: String(version),
            active,
            expires_at: active ? expiresAt : null,
            ...(blocked ? { personal_unavailable: 'account' } : {}),
            ...(input.prepare ? { candidate: key, qr: grid } : {}),
          },
        ],
      });
    }
    if (path === '/lean/skills-pass') {
      expect(input.subject).toBe(subject);
      expect(command).toBeTruthy();
      expect(input.expected_version).toBe(String(version));
      expect(raw).not.toContain(key);
      actions.push(raw);
      active = !!input.fingerprint;
      return reply({ revision: String(++version), reference: subject, outcome: 'saved' });
    }
    return base(path, raw, command);
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          document.documentElement.dataset.lastLink = value;
        },
      },
      configurable: true,
    });
  });
  await home(page);
  const area = page.locator('.lean-area');
  const row = area.getByRole('row').filter({ hasText: 'Sample Learner' });
  const drafts: Array<{ recipient: string; channel: string }> = [];
  await page.exposeFunction(
    '__courseDraft',
    (params: {
      channel: string;
      recipient: string;
      ticket: string;
      subject: string;
      origin: string;
      version: string;
    }) => {
      expect(Object.keys(params).sort()).toEqual([
        'channel',
        'expected_context',
        'origin',
        'recipient',
        'subject',
        'ticket',
        'version',
      ]);
      expect(params.ticket).toBe(key);
      expect(params.origin).toBe('https://staff.example');
      expect(params.subject).toBe(subject);
      expect(params.version).toBe(String(version));
      drafts.push({ channel: params.channel, recipient: params.recipient });
      return { opened: params.channel !== 'sms' };
    },
  );
  // Intercept the entire native method. Neither a mail client nor an external
  // messaging service will receive anything in this exercise.
  await page.evaluate(() => {
    const fixture = window as unknown as {
      __courseDraft: (params: unknown) => Promise<unknown>;
      __TAURI_INTERNALS__: {
        invoke: (cmd: string, req: { method: string; params: unknown }) => Promise<unknown>;
      };
    };
    const api = fixture.__TAURI_INTERNALS__,
      invoke = api.invoke.bind(api);
    api.invoke = (cmd, req) =>
      cmd === 'sidecar_call' && req?.method === 'service.training.share-draft'
        ? fixture.__courseDraft(req.params)
        : invoke(cmd, req);
  });
  const dialog = page.getByRole('dialog', { name: 'Personal course link' });
  return {
    area,
    row,
    dialog,
    drafts,
    actions,
    assignment,
    key,
    active: () => active,
    changeVersion: (by: number) => {
      version += by;
    },
    loseAccount: () => {
      blocked = true;
    },
  };
}

async function personalLink(page: Page, info: TestInfo, browser?: Browser) {
  const {
    area,
    row,
    dialog,
    drafts,
    actions,
    assignment,
    key,
    active,
    changeVersion,
    loseAccount,
  } = await courseLinkPractice(page);
  await nav(page, 'Skills').click();
  await button(area, 'Assignments').click();
  await row.getByRole('checkbox').check();
  await button(area, 'Print selected (1)').click();
  await expect(area.locator('.skills-slip')).toContainText('Sample Learner');
  await button(area, 'Course link').click();
  await expect(dialog).toContainText('Sample Learner');
  await expect(dialog).toContainText('Windows account');
  await expect(area.locator('.skills-slip')).not.toContainText('Course link');
  expect(actions).toHaveLength(0);
  await button(dialog, 'Close').click();
  await button(area, 'View assignments').click();
  await button(row, 'Course link').click();
  await button(dialog, 'Create link').click();
  await expect(button(dialog, 'Copy private link')).toBeVisible();
  await dialog.screenshot({ path: info.outputPath('personal-course-link.png') });
  if (!browser) {
    await button(dialog, 'Email').click();
    const address = dialog.getByLabel('Email address');
    await expect(address).toBeFocused();
    await expect(dialog.locator('button.lean-primary:visible')).toHaveText('Open draft');
    await address.fill('test@site.invalid,other@site.invalid');
    await expect(button(dialog, 'Open draft')).toBeDisabled();
    await address.fill('sample+team@example.invalid');
    await button(dialog, 'Cancel').click();
    await expect(button(dialog, 'Email')).toBeFocused();
    await expect(dialog.locator('button.lean-primary:visible')).toHaveText('Copy private link');
    await button(dialog, 'Email').click();
    await expect(address).toHaveValue('');
    await address.fill('test@site.invalid');
    await address.press('Escape');
    await expect(dialog).toBeVisible();
    await expect(address).toHaveCount(0);
    await expect(button(dialog, 'Email')).toBeFocused();
    expect(drafts).toHaveLength(0);
    await button(dialog, 'Email').click();
    await expect(address).toHaveValue('');
    await address.fill('sample+team@example.invalid');
    await address.press('Enter');
    await expect(dialog).toContainText('Check the draft');
    await button(dialog, 'Text message').click();
    const phone = dialog.getByLabel('Mobile number with country code');
    await expect(phone).toBeFocused();
    await expect(phone).toHaveValue('');
    await phone.fill('+1 (202) 555-0172');
    await button(dialog, 'Open draft').click();
    await expect(dialog).toContainText('Could not open a draft');
    await expect(button(dialog, 'Copy private link')).toBeEnabled();
    await button(dialog, 'WhatsApp').click();
    await expect(phone).toBeFocused();
    await expect(phone).toHaveValue('');
    await phone.fill('+1 (202) 555-0173');
    await dialog.screenshot({ path: info.outputPath('private-draft.png') });
    await button(dialog, 'Open draft').click();
    await expect(dialog).toContainText('Check the draft');
    expect(drafts).toEqual([
      { channel: 'email', recipient: 'sample+team@example.invalid' },
      { channel: 'sms', recipient: '+12025550172' },
      { channel: 'whatsapp', recipient: '+12025550173' },
    ]);
    expect(await dialog.textContent()).not.toContain(key);
  }
  expect(actions).toHaveLength(1);
  await button(dialog, 'Copy private link').click();
  await expect(dialog).toContainText('Link copied');
  const copied = await page.evaluate(() => document.documentElement.dataset.lastLink);
  expect(copied).toBe('https://staff.example/training/#personal=' + key);
  await page.evaluate(() => {
    document.documentElement.dataset.lastLink = '';
  });
  async function revoke() {
    await button(dialog, 'Refresh status').click();
    await button(dialog, 'Revoke').click();
    await button(dialog, 'Revoke link').click();
    await expect(dialog).toContainText('Access revoked');
  }
  if (browser) {
    const { verifyCourseHandoff } = await import('./skillsCourseHandoff');
    if (!copied) throw Error('No link was copied in the practice clipboard.');
    await verifyCourseHandoff(browser, copied, assignment, active, revoke);
    await button(dialog, 'Close').click();
    await button(area, 'Refresh').click();
    await expect(button(area, 'Trainer checks · 1')).toBeVisible();
    await expect(button(row, 'Check work')).toBeVisible();
    await expect(area).toContainText('0 of 1 assignments complete');
    expect(actions).toHaveLength(2);
    return;
  }
  // A replaced link fails before another native handoff or clipboard write.
  changeVersion(1);
  await button(dialog, 'Open draft').click();
  await expect(dialog.getByRole('alert')).toContainText('changed');
  await expect(button(dialog, 'Copy private link')).toHaveCount(0);
  expect(drafts).toHaveLength(3);
  changeVersion(-1);
  await button(dialog, 'Replace').click();
  await button(dialog, 'Replace link').click();
  await expect(button(dialog, 'Copy private link')).toBeVisible();
  changeVersion(1);
  await button(dialog, 'Copy private link').click();
  await expect(dialog.getByRole('alert')).toContainText('changed');
  expect(await page.evaluate(() => document.documentElement.dataset.lastLink)).toBe('');
  await revoke();
  expect(actions).toHaveLength(3);
  loseAccount();
  await button(dialog, 'Refresh status').click();
  await expect(dialog).toContainText('Windows account');
  await expect(button(dialog, 'Create link')).toHaveCount(0);
}

test('Training station · issue a private code once, hide on blur and block a stale replacement @unattended', async ({
  page,
}, info) => {
  const base = leanGuideHandler();
  const key = 'D'.repeat(32);
  const grid = [
    '1111111000110101001111111',
    '1000001010000110001000001',
    '1011101010110000001011101',
    '1011101010110000001011101',
    '1011101001000100001011101',
    '1000001001001101001000001',
    '1111111010101010101111111',
    '0000000011110101000000000',
    '1000001010011011111001110',
    '0101110000011110111110101',
    '1011011101110000100100001',
    '1100110101000010111011100',
    '0100001000111101011111010',
    '1111010000001110000111010',
    '1011011010001000000010111',
    '1011010111101000010000111',
    '1000101001111100111110011',
    '0000000011010100100010000',
    '1111111001011010101011010',
    '1000001000100010100010100',
    '1011101001011100111110101',
    '1011101001111010101010111',
    '1011101001111010000101101',
    '1000001000100010111011000',
    '1111111011111000101010111',
  ];
  await pilotFor(page, ['skills']);
  let version = 0;
  let active = false;
  const expiresAt = await expiry(page, 30);
  const actions: unknown[] = [];
  let reads = 0;
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const { expected_context: context, ...input } = JSON.parse(raw);
    const reply = (values: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, ...values },
    });
    if (path === '/lean/skills-mine')
      return reply({ today: '2026-12-25', assignments: [], targets: [], linked: false });
    if (path === '/lean/skills-queue') return reply({ today: '2026-12-25', assignments: [] });
    if (path === '/lean/skills-passes') {
      reads++;
      expect(input.subjects).toEqual(['STATION']);
      return reply({
        origin: 'https://staff.example',
        items: [
          {
            subject: 'STATION',
            version: String(version),
            active,
            expires_at: active ? expiresAt : null,
            ...(input.prepare ? { candidate: key, qr: grid } : {}),
          },
        ],
      });
    }
    if (path === '/lean/skills-pass') {
      expect(command).toBeTruthy();
      expect(input.expected_version).toBe(String(version));
      expect(raw).not.toContain(key);
      actions.push(input);
      active = !!input.fingerprint;
      return reply({ revision: String(++version), reference: 'STATION', outcome: 'saved' });
    }
    return base(path, raw, command);
  });
  await home(page);
  await nav(page, 'Skills').click();
  const area = page.locator('.lean-area');
  await button(area, 'Assignments').click();
  const panel = area.locator('.skills-pass-setup');
  await expect(panel).toBeVisible();
  expect(reads).toBe(0);
  await panel.locator('summary').click();
  await button(panel, 'Create station pass').click();
  const code = panel.getByRole('img', { name: 'Private station code' });
  await expect(code).toBeVisible();
  expect(actions).toHaveLength(1);
  await panel.screenshot({ path: info.outputPath('station-setup.png') });
  await page.evaluate(() => {
    Object.defineProperty(document, 'hasFocus', { value: () => false, configurable: true });
    window.dispatchEvent(new Event('blur'));
    Reflect.deleteProperty(document, 'hasFocus');
  });
  await expect(code).toHaveCount(0);
  await button(panel, 'Replace').click();
  version++;
  await button(panel, 'Replace code').click();
  await expect(panel).toContainText('This pass changed');
  expect(actions).toHaveLength(1);
  await button(panel, 'Refresh status').click();
  await button(panel, 'Revoke').click();
  await button(panel, 'Revoke access').click();
  await expect(panel).toContainText('Access revoked');
  expect(actions).toHaveLength(2);
  await expect(code).toHaveCount(0);
  await expect(button(panel, 'Create station pass')).toBeVisible();
});
