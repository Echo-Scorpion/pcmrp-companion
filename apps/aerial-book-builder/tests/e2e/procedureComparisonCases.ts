import { expect, test } from '@playwright/test';
import type { ProcedureResponse, ProcedureStep } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

export function procedureComparisonCases() {
  test('Revision changes · match moved steps, changed limits and translations before review @unattended', async ({
    page,
  }, info) => {
    const base = leanGuideHandler();
    const versions: string[] = [];
    const writes: string[] = [];
    let stale = false;
    await pilotFor(page, ['procedures']);
    await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
      if (command) writes.push(path);
      if (path !== '/lean/procedure' && path !== '/lean/procedures')
        return base(path, raw, command);
      const query = JSON.parse(raw);
      const seed = base('/lean/procedure', JSON.stringify({ ...query, procedure_id: 'INS-10' }))
        .data as unknown as ProcedureResponse;
      const current = { ...seed.selected, step_count: 4 };
      const latest = {
        ...current,
        revision: '4',
        status: 'draft' as const,
        approvals: 0,
        revision_note: 'Record the lot before measuring.',
      };
      function reply(body: object) {
        return {
          status: 200,
          data: { contract: 'companion-v1', context: query.expected_context, ...body },
        };
      }
      if (path === '/lean/procedures') return reply({ items: [latest], next_offset: null });
      versions.push(query.revision);
      const old = query.revision === '3';
      const [first, check] = seed.content.steps;
      const local = seed.content.translations![0];
      const [inicio, medir] = local.steps;
      const label = (title: string) => ({
        title,
        instruction: title,
        expected: title + ' complete',
      });
      const lot = label('Record the lot');
      const lote = label('Anotar el lote');
      const revised: ProcedureStep = {
        ...check,
        check: { ...check.check!, maximum: '14.5' },
        instruction_marks: [{ style: 'bold', text: 'Measure', start: 0 }],
      };
      const content = {
        ...seed.content,
        revision_note: old ? current.revision_note : latest.revision_note,
        steps: old
          ? [first, check, lot, label('Attach card')]
          : [lot, first, revised, label('Scan label')],
        translations: [
          {
            ...local,
            steps: old
              ? [inicio, medir, lote, label('Adjuntar tarjeta')]
              : [
                  lote,
                  inicio,
                  { ...medir, expected: 'De 12 a 14.5 mm' },
                  label('Escanear etiqueta'),
                ],
          },
        ],
      };
      return reply({
        ...seed,
        raised_on: '2026-11-02',
        saved_on: old ? '2026-12-18' : '2026-12-25',
        content,
        current,
        latest,
        history: [latest, current],
        selected: old ? (stale ? { ...current, revision: '1' } : current) : latest,
      });
    });
    await home(page);
    await nav(page, 'Procedures').click();
    const area = page.locator('.lean-area');
    await button(area, 'Verify clip spacing').click();
    const history = area.getByText('Revision history and comparison', { exact: true });
    const compare = area.getByRole('region', { name: 'Compare revisions' });
    const only = compare.getByLabel('Changes only');
    const review = area.getByText('Review changes from approved revision 3', { exact: true });
    await expect(review).toBeVisible();
    expect(versions).not.toContain('3');
    await history.click();
    await button(area, 'Compare with 3').click();
    await expect(compare).toContainText('Revision 3 → 4');
    await expect(only).not.toBeChecked();
    await expect(compare.getByRole('heading', { name: 'Match the clip' })).toHaveCount(2);
    await only.check();
    const editions = compare.locator(':scope > .sop-translation.sop-compare > div');
    await expect(editions.nth(0)).toContainText('Measure between the two inside faces.');
    await expect(editions.nth(0)).toContainText('Revision saved 2026-12-18');
    await expect(editions.nth(0)).toContainText('Approved 2026-12-24');
    await expect(editions.nth(1)).toContainText('Record the lot before measuring.');
    await expect(editions.nth(1)).toContainText('Revision saved 2026-12-25');
    await expect(editions.nth(1)).not.toContainText('Approved 2026-12-24');
    await expect(compare).not.toContainText('Match the clip');
    await expect(compare).toContainText('Step 3 → 1 · Moved');
    await expect(compare).toContainText('Step 4 · Added');
    await expect(compare).toContainText('Step 4 · Removed');
    await expect(compare).toContainText('Instruction formatting');
    await expect(compare).toContainText('Measurement limits');
    await expect(compare).toContainText('14.5 mm');
    await compare.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('revision-changes.png') });
    await button(compare, 'Show Spanish changes').click();
    await expect(editions.nth(0)).toContainText('Fecha de creación 2026-11-02');
    await expect(editions.nth(1)).toContainText('Record the lot before measuring.');
    await expect(compare).toContainText('De 12 a 14.5 mm');
    await page.setViewportSize({ width: 690, height: 680 });
    expect(
      await compare.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
    await history.click();
    await expect(compare).toHaveCount(0);
    await review.click();
    await expect(only).toBeChecked();
    await expect(compare).toContainText('Record the lot before measuring.');
    await expect(compare).toContainText('Measurement limits');
    await expect(button(area, 'Approve revision')).toBeDisabled();
    await expect(
      area.getByRole('checkbox', { name: /I reviewed the English instruction/ }),
    ).not.toBeChecked();
    await review.click();
    await expect(compare).toHaveCount(0);
    stale = true;
    await review.click();
    await expect(area.getByRole('alert')).toContainText('These revisions could not be verified');
    await expect(compare).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}
