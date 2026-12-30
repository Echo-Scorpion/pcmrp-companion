import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type {
  LeanReceipt,
  ProcedureResponse,
  SaveProcedure,
  SopDocumentSource,
} from '../../src/service/generated/types.gen';
import { drawing } from './controlledDrawingFixture';
import { documentLessonService, installDocumentLessonFixture } from './guideDocumentsFixture';
import { button, home, nav } from './guideMovie';
import { attachPracticeDiagram, leanGuideHandler, practiceSop } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

async function sourceFixture(page: Page) {
  await pilotFor(page, ['procedures', 'documents']);
  const bytes = drawing();
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const state = { withdrawn: false, held: false };
  const sources: Array<SopDocumentSource | null | undefined> = [];
  const receipts: LeanReceipt[] = [];
  const originals: Array<{ revision: string; sha256: string; withdrawn: boolean }> = [];
  const documents = documentLessonService({
    original: {
      data_base64: bytes.toString('base64'),
      file: { byte_length: bytes.length, media_type: 'application/pdf', sha256 },
    },
    pages: 2,
    withdrawn: () => state.withdrawn,
  });
  await installDocumentLessonFixture(page, (path, raw, command) => {
    if (command) throw new Error('The procedure must never write to Documents.');
    const response = documents(path, raw);
    if (path === '/documents/content') {
      const query = JSON.parse(raw);
      originals.push({
        revision: query.revision,
        sha256: query.sha256,
        withdrawn: state.withdrawn,
      });
    }
    return response;
  });
  const lean = leanGuideHandler();
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const response = lean(path, raw, command);
    if (path === '/lean/save-procedure')
      sources.push((JSON.parse(raw) as SaveProcedure).content.steps[0].document_source);
    if (command && response.status === 200) receipts.push(response.data as unknown as LeanReceipt);
    if (
      path === '/lean/procedure' &&
      response.status === 200 &&
      JSON.parse(raw).procedure_id === practiceSop.procedure_id
    ) {
      const detail = response.data as unknown as ProcedureResponse;
      detail.source_snapshot = 'a'.repeat(64);
      detail.source_status = [
        {
          step: 1,
          state: state.withdrawn ? 'withdrawn' : 'current',
          current_revision: state.withdrawn ? null : '2',
        },
      ];
      detail.held = state.held;
    }
    return response;
  });
  return { state, sources, receipts, originals, sha256 };
}

export function procedureSourceCases() {
  test('Controlled page · link a drawing, verify the saved reference and inspect a withdrawn original @unattended', async ({
    page,
  }, info) => {
    const { state, sources, receipts, originals, sha256 } = await sourceFixture(page);
    await home(page);
    await nav(page, 'Procedures').click();
    const area = page.locator('.lean-area');
    await button(area, 'New procedure').click();
    await area.getByLabel('Procedure ID', { exact: true }).fill(practiceSop.procedure_id);
    await area.getByLabel('Title', { exact: true }).fill(practiceSop.title);
    await area.getByLabel('Station', { exact: true }).fill(practiceSop.station);
    const step = area.getByRole('region', { name: 'Step 1', exact: true });
    await step.getByLabel('Step title').fill(practiceSop.step.title);
    await step.getByLabel('Warning (optional)').fill(practiceSop.step.warning);
    await step.getByLabel('Instruction', { exact: true }).fill(practiceSop.step.instruction);
    await step.getByLabel('Expected result', { exact: true }).fill(practiceSop.step.expected);
    await button(step, 'Link controlled page').click();
    await button(step, 'DW-15 · Revision 2 (B) · Bracket orientation').click();
    await expect(button(step, 'Link page 1')).toBeEnabled();
    await button(step, 'Next drawing page').click();
    await step.getByLabel('Drawing detail or callout (optional)').fill('Right edge of fixture');
    await button(step, 'Link page 2').click();
    const reference = 'DW-15 · Revision 2 · Page 2';
    await expect(step.getByText(reference)).toBeVisible();
    await attachPracticeDiagram(step.getByLabel('Photo', { exact: true }));
    await step.getByLabel('Image description').fill(practiceSop.alt);
    await step.getByLabel('Required check').selectOption('pass');
    await area.getByLabel('What changed?').fill(practiceSop.revision_note);
    await button(area, 'Save draft').click();
    await expect(area.getByText(/^Private draft revision\./)).toBeVisible();
    const panel = area.getByRole('region', { name: 'Controlled document sources' });
    await expect(panel).toContainText(reference);
    await expect(panel).toContainText('Right edge of fixture');
    await expect(panel).toContainText(sha256);
    expect(sources).toEqual([
      { code: 'DW-15', revision: '2', page: 2, detail: 'Right edge of fixture', sha256 },
    ]);
    await area.getByRole('checkbox', { name: /I reviewed the English instruction/ }).check();
    await area.getByLabel('Review note').fill('Checked page two of revision B.');
    await button(area, 'Approve revision').click();
    await expect(button(area, 'Print preview')).toBeVisible();
    await expect(panel).toContainText(reference);
    expect(receipts).toMatchObject(
      ['draft', 'approved'].map((outcome) => ({
        outcome,
        revision: '1',
        reference: practiceSop.procedure_id,
      })),
    );

    // A withdrawn source changes review guidance without creating an operation hold.
    state.withdrawn = true;
    await button(area, 'Refresh').click();
    await expect(panel).toContainText('The original was withdrawn.');
    const hold = area.getByText(/^Hold on this operation\./);
    await expect(hold).toHaveCount(0);
    await expect(button(area, 'Print preview')).toBeVisible();
    await button(panel, 'View saved page').click();
    await expect(panel).toContainText('Historical original · withdrawn.');
    await expect(panel.locator('canvas[data-rendered-page="2"]')).toBeVisible();
    await expect(panel).toContainText('Page 2 of 2');
    await expect(panel).toContainText(sha256);
    expect(originals).toContainEqual({ revision: '2', sha256, withdrawn: false });
    expect(originals).toContainEqual({ revision: '2', sha256, withdrawn: true });
    await panel.screenshot({ path: info.outputPath('instruction-source-withdrawn.png') });

    state.held = true;
    await button(area, 'Refresh').click();
    await expect(hold).toBeVisible();
    await expect(panel).toContainText('The original was withdrawn.');
    await expect(panel).toContainText(reference);
    expect(receipts).toHaveLength(2);
  });
}
