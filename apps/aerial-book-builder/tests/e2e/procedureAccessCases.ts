import { expect, test } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

test('Procedure access · review names, linked work and lost tasks before a single signed change', async ({
  page,
}, info) => {
  const base = leanGuideHandler();
  const employee = 'S-1-5-21-1-2-3-2015';
  const decisions: unknown[] = [];
  const digest = 'b'.repeat(64);
  let state = {
    revision: '0',
    policy: { groups: [], reader_print: true },
    reason: null,
    changed_by: null,
    changed_at: null,
  };
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const { expected_context, ...body } = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: expected_context, ...data },
    });
    if (path === '/lean/procedures')
      return reply({ ...(base(path, raw).data as object), manage_access: true });
    if (path === '/lean/sop-access')
      return reply({
        ...state,
        people: [
          { name: 'Morgan Park', sid: employee },
          { name: 'Second reader', sid: 'S-1-5-21-1-2-3-2016' },
        ],
        folders: ['Production', 'Production / Weld', 'Parts crib'],
        tags: ['Fixture', 'Calibration'],
        preview: !body.proposed
          ? null
          : {
              digest,
              restricted: 4,
              linked: 2,
              examples: ['INS-10', 'INS-12'],
              outstanding: 1,
              unmatched: [],
            },
      });
    if (path === '/lean/sop-set-access') {
      decisions.push({ command, body });
      state = { ...state, revision: '1', policy: body.proposed, reason: body.reason };
      return reply({ outcome: 'sop_configured', reference: 'Procedures', revision: '1' });
    }
    return base(path, raw, command);
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Access and approval').click();
  await expect(area.getByText('No restricted folders or tags')).toBeVisible();
  await button(area, 'Add group').click();
  await area.getByLabel('Group name').fill('Welding leads');
  await expect(button(area, 'Review changes')).toBeDisabled();
  await area.getByRole('checkbox', { name: 'Production / Weld' }).check();
  await expect(area.getByText(/No readers selected/)).toBeVisible();
  await area.getByRole('checkbox', { name: 'Morgan Park' }).check();
  await area.getByRole('checkbox', { name: /Allow readers to print/ }).uncheck();
  await page.screenshot({ path: info.outputPath('access-rules.png') });
  await button(area, 'Review changes').click();
  await expect(area.getByText(/Some people would have tasks/)).toBeVisible();
  await expect(area.getByText('Readers · Morgan Park')).toBeVisible();
  await expect(button(area, 'Save rules')).toBeDisabled();
  await area.getByLabel('Reason for this change').fill('Use the approved copy on screen.');
  await page.setViewportSize({ width: 860, height: 700 });
  await expect.poll(() => area.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('access-review.png') });
  expect(decisions).toEqual([]);
  await button(area, 'Save rules').click();
  await expect(area.getByText('Procedure rules saved.')).toBeVisible();
  expect(decisions).toEqual([
    {
      command: expect.any(String),
      body: {
        proposed: {
          groups: [
            {
              name: 'Welding leads',
              members: [employee],
              tags: [],
              folders: ['Production / Weld'],
            },
          ],
          reader_print: false,
        },
        reviewed: digest,
        expected_revision: '0',
        reason: 'Use the approved copy on screen.',
      },
    },
  ]);
  await expect(area.getByRole('checkbox', { name: 'Morgan Park' })).toBeChecked();
});

test('Procedure access · an open print preview rechecks restrictions, then an access poll clears the screen', async ({
  page,
}) => {
  const base = leanGuideHandler();
  let allow = true;
  await pilotFor(page, ['procedures']);
  await page.clock.install();
  await page.addInitScript(() => {
    if (window !== window.top) return;
    document.addEventListener(
      'readystatechange',
      () => {
        window.__inventoryScenario.role = 'Operator';
        window.__personalReply = ({ path }) => {
          if (path !== '/users/access') return;
          return {
            data: {
              role: 'Operator',
              permissions: window.__inventoryScenario.permissions,
              systems: { enabled: ['procedures'], supervised: [], revision: '1' },
              instruction_visibility: sessionStorage.getItem('test-visibility') ?? undefined,
            },
          };
        };
      },
      { once: true },
    );
    window.print = () => sessionStorage.setItem('test-printed', 'yes');
  });
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const result = base(path, raw, command);
    if (path === '/lean/procedures' || path === '/lean/procedure') {
      return {
        ...result,
        data: { ...(result.data as object), reader_print: allow, manage_access: false },
      };
    }
    return result;
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Verify clip spacing').click();
  await button(area, 'Print preview').click();
  const print = button(area, 'Print or save PDF');
  await expect(print).toBeVisible();
  allow = false;
  await print.click();
  await expect(area.getByText(/procedure is for on-screen use/)).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('test-printed'))).toBeNull();
  await page.evaluate(() => sessionStorage.setItem('test-visibility', 'a'.repeat(64)));
  await page.clock.fastForward(31000);
  await expect(print).toHaveCount(0);
  await expect(button(area, 'Verify clip spacing')).toBeVisible();
  for (const name of ['Print several', 'Access and approval', 'Activity dashboard'])
    await expect(button(area, name)).toHaveCount(0);
  await button(area, 'Verify clip spacing').click();
  await expect(area.getByRole('heading', { name: 'Work instruction' })).toBeVisible();
  await expect(button(area, 'Print preview')).toHaveCount(0);
});

test('Procedure access · a returning filter waits for current results and print rights @unattended', async ({
  page,
}) => {
  const base = leanGuideHandler();
  const reads: string[] = [];
  let allow = false;
  let hold = false;
  const pending: (() => void)[] = [];
  await pilotFor(page, ['procedures']);
  await page.exposeFunction(
    '__leanService',
    async (path: string, raw: string, command?: string) => {
      const result = base(path, raw, command);
      if (path !== '/lean/procedures') return result;
      reads.push(JSON.parse(raw).search);
      const permitted = allow;
      if (hold) await new Promise<void>((resolve) => pending.push(resolve));
      return { ...result, data: { ...(result.data as object), reader_print: permitted } };
    },
  );
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  const search = area.getByRole('searchbox', { name: 'Find procedures' });
  const title = button(area, 'Verify clip spacing');
  const several = button(area, 'Print several');
  const preview = button(area, 'Preview selected');
  const resume = () => {
    hold = false;
    pending.splice(0).forEach((finish) => finish());
  };
  try {
    await expect(title).toBeVisible();
    await expect(several).toHaveCount(0);
    hold = true;
    await search.fill('gauge');
    await expect.poll(() => pending.length).toBe(1);
    expect.soft(await several.count()).toBe(0);
    await search.fill('');
    await expect.poll(() => pending.length).toBe(2);
    expect.soft(await title.count()).toBe(0);
    expect.soft(await several.count()).toBe(0);
    expect(reads.slice(-2)).toEqual(['gauge', '']);
    resume();
    await expect(title).toBeVisible();
    await expect(several).toHaveCount(0);
    allow = true;
    await button(area, 'Refresh').click();
    await several.click();
    await area.getByRole('checkbox', { name: 'Select Verify clip spacing' }).check();
    await expect(preview).toBeEnabled();
    allow = false;
    hold = true;
    await search.fill('clip');
    await expect.poll(() => pending.length).toBe(1);
    expect.soft(await preview.isEnabled()).toBe(false);
    resume();
    await expect(title).toBeVisible();
    await expect(preview).toHaveCount(0);
    await expect(several).toHaveCount(0);
    await expect(button(area, 'Cancel selection')).toHaveCount(0);
    allow = true;
    await button(area, 'Refresh').click();
    await several.click();
    await expect(preview).toBeDisabled();
    await expect(
      area.getByRole('checkbox', { name: 'Select Verify clip spacing' }),
    ).not.toBeChecked();
  } finally {
    resume();
  }
});
