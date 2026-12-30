import { expect, test, type Page } from '@playwright/test';
import type {
  ProcedureQuery,
  ProcedureResponse,
  ProceduresResponse,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

const parent = { procedure_id: 'INS-10', revision: '3' };
const gauge = { procedure_id: 'GAUGE', revision: '6' };
const verify = { procedure_id: 'VERIFY', revision: '2' };
const read = 'Read here · GAUGE · Revision 6';
const full = 'Open linked procedure · GAUGE · Revision 6';

async function fixture(page: Page, draft = false) {
  const base = leanGuideHandler();
  const writes: string[] = [];
  const reads: ProcedureQuery[] = [];
  const state = { access: 'allowed' as 'allowed' | 'denied' | 'wrong' };
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const query = JSON.parse(raw) as ProcedureQuery;
    if (command) writes.push(path);
    if (
      path === '/lean/sop-start' &&
      command &&
      query.procedure_id === parent.procedure_id &&
      query.revision === parent.revision
    )
      return {
        status: 200,
        data: {
          contract: 'companion-v1',
          context: query.expected_context,
          revision: parent.revision,
          reference: 'T-TEST',
          outcome: 'recorded',
        },
      };
    if (draft && path === '/lean/procedures') {
      const result = base(path, raw, command);
      const list = result.data as unknown as ProceduresResponse;
      list.items[0] = { ...list.items[0], status: 'draft', approvals: 0 };
      return result;
    }
    if (path !== '/lean/procedure') return base(path, raw, command);
    reads.push(query);
    const response = base(path, JSON.stringify({ ...query, ...parent }));
    const detail = response.data as unknown as ProcedureResponse;
    if (query.procedure_id === parent.procedure_id) {
      if (draft) {
        detail.selected = detail.latest = { ...detail.selected, status: 'draft', approvals: 0 };
        detail.current = null;
        detail.history = [detail.selected];
      }
      detail.content.steps[1].link = gauge;
      detail.links_changed = [{ ...gauge, revision: '9' }];
      return response;
    }
    const target = query.procedure_id === gauge.procedure_id ? gauge : verify;
    if (
      query.procedure_id !== target.procedure_id ||
      query.revision !== target.revision ||
      state.access === 'denied'
    )
      return { status: 409, data: { error: 'lean_missing' } };
    const child = target === gauge;
    const title = child ? 'Set the gauge' : 'Check the reference mark';
    const selected = {
      ...detail.selected,
      ...target,
      title,
      languages: child ? ['en', 'es'] : ['en'],
      revision: state.access === 'wrong' ? '9' : target.revision,
    };
    detail.selected = selected;
    detail.current = detail.latest = child ? { ...selected, revision: '9' } : selected;
    detail.history = [selected];
    detail.content = {
      ...detail.content,
      procedure_id: target.procedure_id,
      title,
      steps: [
        {
          title: 'Find the mark',
          instruction: 'Read the mark on the fixture.',
          expected: 'Mark A',
          link: child ? verify : parent,
          check: { kind: 'pass' },
        },
      ],
      translations: child
        ? [
            {
              language: 'es',
              title: 'Preparar el calibre',
              steps: [
                {
                  title: 'Localizar la marca',
                  instruction: 'Lea la marca en la pieza.',
                  expected: 'Marca A',
                },
              ],
            },
          ]
        : [],
    };
    return response;
  });
  await home(page);
  await nav(page, 'Procedures').click();
  return { area: page.locator('.lean-area'), writes, reads, state };
}

export function linkedStepCases() {
  test('Linked steps · read in place, keep the running job, result and timer, and stop cycles @unattended', async ({
    page,
  }, info) => {
    const { area, reads, writes } = await fixture(page);
    await button(area, 'Verify clip spacing').click();
    await area.getByLabel('Job', { exact: true }).fill('WO-26');
    await button(area, 'Start timer').click();
    await expect(area.getByText('Timer started', { exact: true })).toBeVisible();
    await button(area, 'Next step').click();
    const result = area.getByRole('textbox', { name: 'Step 2 result (mm)' });
    await result.fill('13');
    await area.getByText('Report a problem', { exact: true }).click();
    const note = area.getByRole('textbox', { name: /Feedback for Step 2/ });
    await note.fill('Please show the other edge as well.');
    const parentLanguage = area.getByRole('combobox', { name: 'Language', exact: true });
    expect(reads.filter((q) => q.procedure_id !== parent.procedure_id)).toHaveLength(0);
    await button(area, read).click();
    const panel = area.getByRole('region', { name: 'Reference only · GAUGE' });
    await expect(panel).toContainText('Your instruction · INS-10 · Revision 3 · Step 2');
    await expect(panel).toContainText('GAUGE · Approved · Revision 6');
    await expect(panel).toContainText('Revision 9 is now current.');
    await expect(
      panel.getByRole('button', {
        name: /Record checks|Submit feedback|Start timer|Acknowledge reading/,
      }),
    ).toHaveCount(0);
    await expect(panel.getByRole('textbox')).toHaveCount(0);
    await expect(result).toHaveValue('13');
    await expect(area.getByText('Timer started', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 780, height: 680 });
    await expect
      .poll(() => area.evaluate((node) => node.scrollWidth - node.clientWidth))
      .toBeLessThanOrEqual(1);
    await area
      .locator('.sop-linked-step')
      .screenshot({ path: info.outputPath('inline-linked-step.png') });
    const language = panel.getByRole('combobox', { name: 'Reference language' });
    await language.selectOption('es');
    await expect(panel).toContainText('Preparar el calibre');
    await expect(parentLanguage).toHaveValue('en');
    const dialog = page.getByRole('dialog', { name: /Reference only · GAUGE/ });
    await button(area, full).click();
    await expect(dialog).toContainText('Preparar el calibre');
    await page.keyboard.press('Escape');
    await expect(button(area, full)).toBeFocused();
    await expect(language).toHaveValue('es');
    await button(panel, 'Abrir procedimiento vinculado · VERIFY · Revisión 2').click();
    const nested = area.getByRole('region', { name: 'Reference only · VERIFY' });
    await expect(nested).toContainText('This revision has no copy in your language.');
    await expect(nested).toContainText('Check the reference mark');
    const priorCount = reads.length;
    await button(nested, 'Open linked procedure · INS-10 · Revision 3').click();
    await expect(area.getByText(/This revision is already open/)).toBeVisible();
    expect(reads).toHaveLength(priorCount);
    await button(area, 'GAUGE · Revision 6').first().click();
    await expect(language).toHaveValue('es');
    await button(panel, 'Back to my steps').click();
    await expect(button(area, read)).toBeFocused();
    await expect(result).toHaveValue('13');
    await expect(note).toHaveValue('Please show the other edge as well.');
    await button(area, full).click();
    await expect(dialog).toContainText('Set the gauge');
    await page.keyboard.press('Escape');
    await expect(button(area, full)).toBeFocused();
    await expect(area.getByLabel('Job', { exact: true })).toHaveValue('WO-26');
    await expect(result).toHaveValue('13');
    await expect(note).toHaveValue('Please show the other edge as well.');
    await expect(parentLanguage).toHaveValue('en');
    await expect(area.getByText('Timer started', { exact: true })).toBeVisible();
    expect(writes).toEqual(['/lean/sop-start']);
    for (const { expected_context, ...query } of reads.filter(
      (q) => q.procedure_id !== parent.procedure_id,
    )) {
      expect(expected_context).toBeTruthy();
      expect(query).toEqual(query.procedure_id === gauge.procedure_id ? gauge : verify);
    }
  });

  test('Linked steps · keep supervisor notes and language review separate from reading a child @unattended', async ({
    page,
  }) => {
    const { area, writes } = await fixture(page, true);
    await button(area, 'Verify clip spacing').click();
    await expect(area.getByText(/^Private draft revision\./)).toBeVisible();
    const reviewed = area.getByRole('checkbox', { name: /I reviewed the English instruction/ });
    const note = area.getByLabel('Review note');
    await reviewed.check();
    await note.fill('Verify the gauge revision before approval.');
    await button(area, read).click();
    const panel = area.getByRole('region', { name: 'Reference only · GAUGE' });
    await expect(panel).toContainText('GAUGE · Approved · Revision 6');
    await panel.getByRole('combobox', { name: 'Reference language' }).selectOption('es');
    await expect(panel).toContainText('Preparar el calibre');
    await page.keyboard.press('Escape');
    await expect(button(area, read)).toBeFocused();
    await expect(reviewed).toBeChecked();
    await expect(note).toHaveValue('Verify the gauge revision before approval.');
    await expect(area.getByText('Still to review · Spanish')).toBeVisible();
    await expect(button(area, 'Approve revision')).toBeDisabled();
    expect(writes).toEqual([]);
  });

  test('Linked steps · keep review read-only when a reference is withdrawn, denied or mismatched @unattended', async ({
    page,
  }) => {
    const { area, state, writes } = await fixture(page);
    const scan = area.getByLabel('Scan station code or enter procedure ID');
    await scan.fill('REV/INS-10/3');
    await scan.press('Enter');
    await expect(area.getByText('Printed reference · INS-10 · Revision 3')).toBeVisible();
    await button(area, read).click();
    const panel = area.getByRole('region', { name: 'Reference only · GAUGE' });
    await expect(panel).toContainText('Set the gauge');
    for (const access of ['denied', 'wrong'] as const) {
      state.access = access;
      await button(panel, 'Refresh reference').click();
      await expect(panel.getByRole('alert')).toContainText('Check the revision and your access');
      await expect(panel).not.toContainText('Set the gauge');
      await expect(area.getByText('Measure the spacing', { exact: true })).toBeVisible();
    }
    await button(area, 'Close reference · GAUGE · Revision 6').click();
    await expect(button(area, read)).toBeFocused();
    await expect(
      area.getByRole('button', {
        name: /Start timer|Record checks|Submit feedback|Acknowledge reading/,
      }),
    ).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}
