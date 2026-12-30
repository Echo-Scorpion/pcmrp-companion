import { createHash, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type {
  ProcedureResponse,
  SopCopyItem,
  SopCopiesQuery,
  SopIssue,
  SopPlacement,
  SopUpload,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';
import { leanGuideHandler } from './leanGuideFixture';

async function verifyPaper(exact: Buffer, id: string) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: Uint8Array.from(exact), useSystemFonts: true });
  try {
    const doc = await task.promise;
    expect(doc.numPages).toBeGreaterThan(1);
    for (let n = 1; n <= doc.numPages; n++) {
      const sheet = await doc.getPage(n);
      const content = (await sheet.getTextContent()).items
        .map((entry) => ('str' in entry ? entry.str : ''))
        .join('')
        .replace(/\s/g, '');
      expect(content).toContain(id);
      expect(content).toContain('Bluefixtureboard');
      expect(content).toContain('INS-10');
      expect(content).toContain('Revision3');
      expect(sheet.getViewport({ scale: 1 }).width).toBeGreaterThan(780);
    }
  } finally {
    await task.destroy();
  }
}

async function register(page: Page, existing = false) {
  let verify: (() => Promise<void>) | undefined;
  const base = leanGuideHandler();
  const state = {
    held: false,
    changed: false,
    saved: 0,
    protected: 0,
    checks: 0,
    picker: 'normal',
    verifyPaper: async () => {
      if (!verify) throw new Error('No paper copy was rendered');
      await verify();
    },
  };
  const uploads = new Map<number, Buffer>();
  let exact: Buffer;
  let item: SopCopyItem | undefined;
  if (existing)
    item = {
      copy_id: 'P' + 'C'.repeat(24),
      procedure_id: 'INS-10',
      revision: '3',
      current: '3',
      title: 'Verify clip spacing',
      pages: 2,
      size: 9641,
      location: 'Blue fixture board',
      paper: { cover: true },
      language: 'en',
      sha256: 'e'.repeat(64),
      status: 'issued',
      version: '1',
      held: false,
      replace: false,
      events: [
        {
          action: 'issued',
          version: '1',
          at: '2026-12-24T15:00:00Z',
          actor: 'Robin Lane',
          note: null,
        },
      ],
    };
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    expect(path).not.toBe('/lean/sop-protected-pdf');
    expect(raw.includes('"password"')).toBe(false);
    const request = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: request.expected_context, ...data },
    });
    if (path === '/lean/procedure') {
      const response = base(path, raw, command);
      const data = response.data as ProcedureResponse;
      if (request.check_library_holds) {
        state.checks++;
        data.held = state.held;
      }
      data.content.paper = { cover: true, orientation: 'landscape', steps_per_page: 2 };
      return response;
    }
    if (path === '/lean/sop-upload' && command) {
      const piece: SopUpload = request;
      expect(piece.purpose).toBe('instruction');
      uploads.set(piece.part, Buffer.from(piece.data, 'base64'));
      return reply({ outcome: 'saved', reference: piece.sha256, revision: String(piece.part + 1) });
    }
    if (path === '/lean/sop-issue' && command) {
      const issue: SopIssue = request;
      const received = Buffer.concat(Array.from(uploads.values()));
      expect(received.equals(exact)).toBe(true);
      expect(issue.sha256).toBe(createHash('sha256').update(exact).digest('hex'));
      expect(issue.size).toBe(exact.length);
      expect(issue.pages).toBeGreaterThan(1);
      expect(issue.reviewed).toBe(true);
      expect(issue.paper.cover).toBe(true);
      expect(issue.paper.cover_notes).toBeFalsy();
      expect(issue.copy_id).toMatch(/^P[A-F0-9]{24}$/);
      expect(issue.location).toBe('Blue fixture board');
      item = {
        procedure_id: issue.procedure_id,
        copy_id: issue.copy_id,
        revision: issue.revision,
        current: issue.revision,
        title: 'Verify clip spacing',
        pages: issue.pages,
        size: issue.size,
        location: issue.location,
        paper: issue.paper,
        language: issue.language,
        sha256: issue.sha256,
        status: 'issued',
        version: '1',
        held: false,
        replace: false,
        events: [
          {
            action: 'issued',
            version: '1',
            at: '2026-12-24T15:00:00Z',
            actor: 'Robin Lane',
            note: null,
          },
        ],
      };
      return reply({ outcome: 'sop_issued', reference: item.copy_id, revision: '1' });
    }
    if (path === '/lean/sop-copies') {
      const query: SopCopiesQuery = request;
      const replace = state.changed && item?.status !== 'withdrawn';
      const include =
        item &&
        (!query.search || item.copy_id.includes(query.search)) &&
        (query.include_withdrawn !== false || item.status !== 'withdrawn') &&
        (!query.replacements || replace);
      return reply({
        items:
          item && include
            ? [{ ...item, held: state.held, replace, current: state.changed ? '4' : item.current }]
            : [],
        next_offset: null,
      });
    }
    if (path === '/lean/sop-placement' && item && command) {
      const action: SopPlacement = request;
      expect(action.expected_version).toBe(item.version);
      expect(action.copy_id).toBe(item.copy_id);
      item.status = action.action;
      item.version = String(Number(item.version) + 1);
      item.events.push({
        action: action.action,
        version: item.version,
        at: '2026-12-24T16:00:00Z',
        actor: 'Sam Park',
        note: action.note ?? null,
      });
      return reply({
        outcome: 'sop_' + item.status,
        reference: item.copy_id,
        revision: item.version,
      });
    }
    return base(path, raw, command);
  });
  await page.exposeFunction(
    '__copyPrint',
    async (method: string, params: Record<string, unknown>) => {
      expect(params.expected_context).toBeTruthy();
      if (method.endsWith('save-pdf')) {
        const { password, ...selection } = params;
        const protectedCopy = typeof password === 'string';
        expect(Object.keys(selection).sort()).toEqual([
          'copy_id',
          'expected_context',
          'expected_state',
          'procedure_id',
          'revision',
          'sha256',
        ]);
        expect(params.sha256).toBe(item?.sha256);
        expect(params.expected_state).toEqual({
          version: item?.version,
          status: item?.status,
          held: state.held,
          replace: state.changed,
          current: state.changed ? '4' : item?.current,
        });
        if (state.picker === 'withdrawn') return { saved: false, changed: true };
        if (state.picker === 'hold-after-save') state.held = true;
        state.saved++;
        if (protectedCopy) state.protected++;
        return { saved: true, protected: protectedCopy };
      }
      expect(Object.keys(params)).toEqual(['expected_context']);
      const paper = page.locator('body > article.lean-paper > .sop-sheet[data-copy-id]');
      await expect(paper).toHaveCount(1);
      const id = await paper.getAttribute('data-copy-id');
      expect(id).toMatch(/^P[A-F0-9]{24}$/);
      exact = await page.pdf({ preferCSSPageSize: true, format: 'Letter', printBackground: true });
      if (process.env.COMPANION_LEAN_VISUAL === '1')
        await writeFile(test.info().outputPath('station.pdf'), exact);
      // Let the app review the actual bytes without waiting for the test runner's PDF parser.
      const printed = exact;
      if (!id) throw new Error('Missing copy ID');
      verify = () => verifyPaper(printed, id);
      return { data: exact.toString('base64') };
    },
  );
  await page.addInitScript(() => {
    if (window !== window.top) return;
    window.addEventListener(
      'DOMContentLoaded',
      () => {
        type Request = { method: string; params: Record<string, unknown> };
        const desktop = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, r: Request) => Promise<unknown> };
          __copyPrint: (method: string, params: Record<string, unknown>) => Promise<unknown>;
        };
        const ipc = desktop.__TAURI_INTERNALS__,
          call = ipc.invoke.bind(ipc);
        ipc.invoke = async (cmd, r) =>
          cmd === 'sidecar_call' &&
          ['service.procedure.render-pdf', 'service.procedure.save-pdf'].includes(r?.method)
            ? desktop.__copyPrint(r.method, r.params)
            : call(cmd, r);
      },
      { once: true },
    );
  });
  return state;
}

test('Protected procedure PDF · tracked copies respect hold and reference warnings without issuing paper @unattended', async ({
  page,
}) => {
  const state = await register(page, true);
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Paper copies').click();
  const list = area.getByRole('group', { name: 'Tracked paper copies' });
  const launch = button(list, 'Save with password');
  const prompt = page.getByRole('dialog', { name: 'Save with password' });
  await launch.click();
  await expect(prompt).toContainText('Blue fixture board');
  await button(prompt, 'Cancel').click();
  expect(state.saved).toBe(0);
  const protect = async () => {
    const key = randomUUID();
    await launch.click();
    await prompt.getByLabel('PDF password', { exact: true }).fill(key);
    await prompt.getByLabel('Repeat PDF password').fill(key);
    await button(prompt, 'Save protected PDF').click();
    await expect(prompt).toHaveCount(0);
  };
  state.picker = 'withdrawn';
  await protect();
  await expect(list.getByRole('alert')).toContainText('Copy changed while choosing');
  expect(state.saved).toBe(0);
  state.picker = 'normal';
  await protect();
  await expect(list).toContainText('Protected PDF saved. Print one copy and confirm placement.');
  state.picker = 'hold-after-save';
  await protect();
  await expect(list).toContainText('Keep the saved PDF off the station.');
  await expect(button(list, 'Confirm placement')).toHaveCount(0);
  await expect(launch).toHaveCount(0);
  await button(list, 'Reference PDF').click();
  state.picker = 'normal';
  await protect();
  await expect(list).toContainText('Protected copy saved. Keep it off the shop floor.');
  expect(state.protected).toBe(3);
  expect(state.saved).toBe(3);
});

test('Station paper · only issue the checked PDF, then place and retire it @unattended', async ({
  page,
}) => {
  await page.clock.install();
  const state = await register(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  const fit = async (file: string) => {
    await expect
      .poll(() => area.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    if (process.env.COMPANION_LEAN_VISUAL === '1')
      await page.screenshot({ path: test.info().outputPath(file + '.png') });
  };
  await button(area, 'Verify clip spacing').click();
  await button(area, 'Print preview').click();
  await button(area, 'Track a paper copy').click();
  await area.getByLabel('Where will you put it?').fill('Blue fixture board');
  const accessChecks = () =>
    page.evaluate(
      () => window.__inventoryRequests.filter((r) => r.params.path === '/users/access').length,
    );
  const before = await accessChecks();
  await page.clock.fastForward(31_000);
  await expect.poll(accessChecks).toBeGreaterThan(before);
  await expect(area.getByLabel('Where will you put it?')).toHaveValue('Blue fixture board');
  state.held = true;
  await button(area, 'Review PDF').click();
  await expect(area.getByText(/Work is on hold. Ask the supervisor/)).toBeVisible();
  state.held = false;
  await button(area, 'Review PDF').click();
  const pdf = area.locator('.sop-copy-reader');
  await expect(pdf.locator('canvas')).toHaveAttribute('data-rendered-page', '1', {
    timeout: 45000,
  });
  await expect(page.locator('body > .lean-paper')).toHaveCount(0);
  await state.verifyPaper();
  const issue = button(area, 'Issue this copy');
  await expect(issue).toBeDisabled();
  await fit('review');
  const next = button(pdf, 'Next PDF page');
  for (let n = 2; n < 65 && (await next.isEnabled()); n++) {
    await next.click();
    await expect(pdf.locator('canvas')).toHaveAttribute('data-rendered-page', String(n));
  }
  await issue.click();
  await expect(area.getByText('Awaiting placement')).toBeVisible();
  expect(state.checks).toBeGreaterThanOrEqual(3);
  state.picker = 'withdrawn';
  await button(area, 'Save issued PDF').click();
  await expect(area.getByText(/Copy changed while choosing a file/)).toBeVisible();
  expect(state.saved).toEqual(0);
  state.picker = 'hold-after-save';
  await button(area, 'Save issued PDF').click();
  await expect(area.getByText(/Keep the saved PDF off the station/)).toBeVisible();
  await expect(area.getByText(/PDF saved. Print one/)).toHaveCount(0);
  state.held = false;
  state.picker = 'normal';
  await button(area.getByRole('group', { name: 'Tracked paper copies' }), 'Refresh').click();
  await button(area, 'Save issued PDF').click();
  await expect(area.getByText(/PDF saved. Print one/)).toBeVisible();
  expect(state.saved).toEqual(2);
  await button(area, 'Confirm placement').click();
  await button(area, 'I posted this sheet').click();
  await expect(area.getByText('In use', { exact: true })).toBeVisible();
  state.changed = true;
  await button(area, 'Back to steps').click();
  await area.locator('.lean-heading').getByRole('button', { name: 'Back', exact: true }).click();
  await button(area, 'Paper copies').click();
  const list = area.getByRole('group', { name: 'Tracked paper copies' });
  const scope = list.getByRole('combobox', { name: 'Show', exact: true });
  await scope.selectOption('replace');
  await expect(list.getByText(/Rev 4 is now approved/)).toBeVisible();
  await expect(button(list, 'Confirm placement')).toHaveCount(0);
  await button(list, 'Reference PDF').click();
  await expect(list.getByText(/reference only/)).toBeVisible();
  await button(list, 'Save for reference').click();
  await expect(list.getByText(/Reference saved/)).toBeVisible();
  await button(list, 'Reference PDF').click();
  await button(list, 'Cancel').click();
  await button(list, 'Withdraw copy').click();
  await expect(button(list, 'Record withdrawal')).toBeDisabled();
  await list.getByLabel('What happened to this copy?').fill('Old sheet removed from the board');
  await fit('replace');
  await button(list, 'Record withdrawal').click();
  await expect(list.getByText(/No active copies/)).toBeVisible();
  await scope.selectOption('all');
  await list.getByText('Copy history and print settings').click();
  await expect(list.getByText('Old sheet removed from the board')).toBeVisible();
  await expect(list.getByText(/Issued by Robin Lane/)).toBeVisible();
  await expect(list.getByText(/Placed by Sam Park/)).toBeVisible();
  await page.setViewportSize({ width: 930, height: 645 });
  await fit('history');
});
