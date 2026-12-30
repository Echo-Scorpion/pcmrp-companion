import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { ProcedureResponse, SaveProcedure } from '../../src/service/generated/types.gen';
import { documentLessonFile, installDocumentLessonFixture } from './guideDocumentsFixture';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import { inspectArchive, publishedLibrary } from './procedureArchiveFixture';

const original = documentLessonFile();
const sha256 = createHash('sha256').update(original.buffer).digest('hex');
const source = { code: 'WI-004', revision: '1', page: 1, manual: true as const, sha256 };
const file = { media_type: 'application/pdf', byte_length: original.buffer.length, sha256 };
// Change a coordinate while keeping the synthetic PDF object's byte length and offsets.
const other = Buffer.from(original.buffer.toString('ascii').replace('392 142', '390 142'), 'ascii');
const otherHash = createHash('sha256').update(other).digest('hex');
const originals = [
  { code: source.code, title: 'Measure clearance', bytes: original.buffer, file },
  { code: 'WI-005', title: 'Measure depth', bytes: other, file: { ...file, sha256: otherHash } },
];
const csv =
  'File,Procedure ID,Revision,Title,Station,Language,Folder,Tags,Review date,Revision note,Instruction,Expected result\r\n' +
  'Practice.pdf,WI-004,A,Measure clearance,Bay 4,en,,,,Initial import,Read the gauge.,12.50 mm\r\n';

async function fixture(page: Page, mode: 'supervisor' | 'reader' | 'private' | 'archive') {
  await pilotFor(page, ['procedures', 'documents']);
  const supervisor = mode === 'supervisor' || mode === 'archive';
  await page.addInitScript(() => {
    window.__brandFixture = true;
  });
  if (!supervisor)
    await page.addInitScript(() => {
      document.addEventListener(
        'readystatechange',
        () => {
          window.__inventoryScenario.role = 'Operator';
          window.__inventoryScenario.permissions = {
            assign_part_types: false,
            manage_part_types: false,
            manage_users: false,
            submit_suggestions: false,
            purchasing: false,
          };
          for (const setting of window.__pilotSettings!.settings) setting.supervisors = [];
        },
        { once: true },
      );
    });
  const state = {
    requests: 0,
    grant: mode === 'reader' || mode === 'archive',
    archive: mode === 'archive' ? publishedLibrary(source) : undefined,
    exportChecks: 0,
    superseded: false,
    saved: [] as SaveProcedure[],
    approved: new Set<string>(mode === 'supervisor' ? [] : [source.code]),
    uploaded: '',
    uploads: new Map<string, string>(),
  };
  await installDocumentLessonFixture(page, (path, raw, command) => {
    const body = JSON.parse(raw);
    const reply = (response: object) => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      bodyBase64: Buffer.from(
        JSON.stringify({ contract: 'companion-v1', context: body.expected_context, ...response }),
      ).toString('base64'),
    });
    const item = originals.find((row) =>
      path === '/documents/upload' ? row.file.sha256 === body.file.sha256 : row.code === body.code,
    );
    if (!item) throw Error('Unexpected manual number');
    if (path === '/documents/list' && supervisor && !state.approved.has(item.code))
      return reply({ items: [], next_offset: null });
    if (
      path === '/documents/upload' &&
      supervisor &&
      command &&
      body.offset === 0 &&
      body.data_base64 === item.bytes.toString('base64') &&
      body.file.sha256 === item.file.sha256
    ) {
      state.uploaded = body.upload_id;
      state.uploads.set(item.code, body.upload_id);
      return reply({ upload_id: body.upload_id, received: item.bytes.length });
    }
    if (
      path === '/documents/approve' &&
      supervisor &&
      command &&
      body.upload_id &&
      body.upload_id === state.uploads.get(item.code) &&
      body.expected_revision === '0' &&
      body.confirmed &&
      body.kind === 'sop' &&
      body.sha256 === item.file.sha256
    ) {
      state.approved.add(item.code);
      return reply({ code: body.code, revision: '1' });
    }
    if (!state.approved.has(item.code) || body.revision !== '1' || command)
      throw Error('Unexpected original request');
    if (path === '/documents/detail') {
      if (body.for_export) state.exportChecks++;
      const superseded = state.superseded && state.exportChecks > 1;
      return reply({
        publication: {
          code: item.code,
          kind: 'sop',
          title: item.title,
          label: 'A',
          revision: '1',
          latest_revision: superseded ? '2' : '1',
          latest_label: superseded ? 'B' : 'A',
          status: superseded ? 'superseded' : 'current',
          approved: {
            sid: body.expected_context.actor_sid,
            name: 'Taylor',
            at: '2026-12-25T10:00:00Z',
          },
          scope: {},
          reason: 'Initial import',
          withdrawn: null,
          withdrawal_reason: null,
        },
        definition: {
          file: item.file,
          pages: 1,
          fields: [],
          instructions: '',
          source: 'Other',
          reference: null,
          source_version: null,
        },
        link: null,
        entry: null,
      });
    }
    if (path === '/documents/content' && state.grant && body.sha256 === item.file.sha256) {
      state.requests++;
      return reply({
        code: item.code,
        revision: '1',
        file: item.file,
        data_base64: item.bytes.toString('base64'),
      });
    }
    throw Error('Unexpected manual request');
  });
  const handler = leanGuideHandler();
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const archive = state.archive?.read(path, raw);
    if (archive) return archive;
    if (path === '/lean/sop-brand' && !command && supervisor)
      return {
        status: 200,
        data: {
          contract: 'companion-v1',
          context: JSON.parse(raw).expected_context,
          available: true,
          revision: '2',
          brand: { name: 'Practice mark' },
        },
      };
    if (path === '/lean/save-procedure' && command && supervisor) {
      const submitted = JSON.parse(raw) as SaveProcedure;
      if (!state.approved.has(submitted.content.procedure_id)) throw Error('Unapproved manual');
      state.saved.push(submitted);
      return {
        status: 200,
        data: {
          contract: 'companion-v1',
          context: submitted.expected_context,
          reference: submitted.content.procedure_id,
          outcome: 'draft',
          revision: '1',
        },
      };
    }
    const answer = handler(path, raw, command);
    if (path === '/lean/procedure' && answer.status === 200 && !supervisor) {
      const copy = structuredClone(answer.data) as unknown as ProcedureResponse;
      copy.content.steps = copy.content.steps.slice(0, 1);
      copy.content.translations?.forEach((t) => {
        t.steps = t.steps.slice(0, 1);
      });
      if (state.grant) {
        copy.manual = source;
        copy.staff_manual_url =
          'https://practice.invalid/training/#manual=' + copy.selected.procedure_id;
        copy.staff_manual_grid = Array.from({ length: 21 }, () => '01'.repeat(10) + '0');
      }
      return { ...answer, data: copy };
    }
    return answer;
  });
  await home(page);
  await nav(page, 'Procedures').click();
  return state;
}

export function procedureManualCases() {
  test('Manual export · save complete ZIP checks every folder, language and published original twice @unattended', async ({
    page,
  }) => {
    const state = await fixture(page, 'archive');
    const commands = await inspectArchive(page);
    const area = page.locator('.lean-area');
    await button(area, 'Browse folders').click();
    await area.getByRole('combobox', { name: 'Tag', exact: true }).selectOption('Inside');
    await expect(area).not.toContainText('Inspection 21');
    await button(area, 'Export all').click();
    await expect(area).toContainText('21 approved procedures across all folders');
    await button(area, 'Save complete ZIP').click();
    await expect(area).toContainText('Saved the ZIP with 21 approved procedures.');
    const actions = await commands();
    const start = actions.find((c) => c.action === 'begin');
    expect(start?.items.map((item) => item.procedure_id)).toEqual(
      Array.from({ length: 21 }, (_, i) => 'WI-' + String(i + 1).padStart(3, '0')),
    );
    expect(start?.items.at(-1)).toMatchObject({ procedure_id: 'WI-021', languages: ['en', 'es'] });
    expect(actions.filter((c) => c.action === 'content')).toHaveLength(21);
    expect(actions.filter((c) => c.action === 'word')).toHaveLength(41);
    expect(actions.filter((c) => c.action === 'manual')).toMatchObject([
      {
        procedure_id: source.code,
        revision: '3',
        sha256,
        mime: 'application/pdf',
        data: original.buffer.toString('base64'),
      },
    ]);
    expect(actions.slice(-2).map((c) => c.action)).toEqual(['choose', 'finish']);
    if (process.env.COMPANION_TEST_ARCHIVE === '1')
      await writeFile(test.info().outputPath('procedure-archive.json'), JSON.stringify(actions), {
        flag: 'wx',
      });
    expect(state.requests).toBe(1);
    expect(state.exportChecks).toBe(2);
    expect(state.archive?.pages.filter((at) => at === 20).length).toBeGreaterThanOrEqual(3);
    expect(state.archive?.reads.filter((id) => id === 'WI-021')).toHaveLength(2);
    expect(state.archive?.verification.reviews).toBe(1);
    expect(state.saved).toEqual([]);
  });

  test('Manual export · a stop warning on the first instruction during the last read cancels the staged ZIP @unattended', async ({
    page,
  }) => {
    const state = await fixture(page, 'archive');
    state.archive!.verification.holdFirst = true;
    const commands = await inspectArchive(page);
    const area = page.locator('.lean-area');
    await button(area, 'Browse folders').click();
    await button(area, 'Export all').click();
    await button(area, 'Save complete ZIP').click();
    await expect(area).toContainText('The library changed while it was loading.');
    const actions = await commands();
    expect(actions.slice(-2).map((c) => c.action)).toEqual(['choose', 'cancel']);
    expect(actions.some((c) => c.action === 'finish')).toBe(false);
    expect(state.archive?.verification.reviews).toBe(1);
    expect(state.archive?.reads.filter((id) => id === 'WI-001')).toHaveLength(2);
    expect(state.archive?.reads.at(-1)).toBe('WI-021');
  });

  test('Manual export · a superseded controlled original cancels the ZIP after destination review @unattended', async ({
    page,
  }) => {
    const state = await fixture(page, 'archive');
    state.superseded = true;
    const commands = await inspectArchive(page);
    const area = page.locator('.lean-area');
    await button(area, 'Browse folders').click();
    await button(area, 'Export all').click();
    await button(area, 'Save complete ZIP').click();
    await expect(area).toContainText('The published manual or your access changed.');
    const actions = await commands();
    expect(actions.slice(-2).map((c) => c.action)).toEqual(['choose', 'cancel']);
    expect(actions.some((c) => c.action === 'finish')).toBe(false);
    expect(state.requests).toBe(1);
    expect(state.exportChecks).toBe(2);
  });

  test('Manual import · reversed TSV originals cross two groups without uploading an unreadable file @unattended', async ({
    page,
  }) => {
    const state = await fixture(page, 'supervisor');
    const area = page.locator('.lean-area');
    await button(area, 'Browse folders').click();
    await button(area, 'Import manuals').click();
    const [header, valid] = csv.split('\r\n');
    const invalid = Array.from({ length: 7 }, (_, i) => ({
      name: 'Unreadable-' + i + '.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('Broken test PDF ' + i),
    }));
    const lines = [
      header,
      valid,
      ...invalid.map((file, i) =>
        valid.replace('Practice.pdf', file.name).replace('WI-004', 'WI-12' + i),
      ),
      valid
        .replace('Practice.pdf', 'Depth.pdf')
        .replace('WI-004', 'WI-005')
        .replace('Measure clearance', 'Measure depth'),
    ];
    const tsv = lines.join('\r\n').replaceAll(',', '\t');
    await area
      .getByLabel('Manual files')
      .setInputFiles([
        { ...original, name: 'Depth.pdf', buffer: other },
        ...invalid,
        { ...original, name: 'Practice.pdf' },
      ]);
    const sheet = (text: string) =>
      area.getByLabel('Matching spreadsheet').setInputFiles({
        name: 'index.tsv',
        mimeType: 'text/tab-separated-values',
        buffer: Buffer.from(text),
      });
    await sheet(tsv.replace('Depth.pdf', 'Absent.pdf'));
    await button(area, 'Review file matches').click();
    await expect(area).toContainText('Row 10');
    await expect(area).toContainText('This file is missing or already matched');
    expect(state.uploads.size).toBe(0);
    await sheet(tsv);
    await button(area, 'Review file matches').click();
    for (const [i, item] of originals.entries()) {
      await expect(area).toContainText(i ? 'File matches · 9–9' : 'File matches · 1–8');
      await button(area, 'Prepare this group').click();
      if (!i) {
        await expect(area).toContainText('Unreadable originals are excluded');
        await expect(area.getByLabel('Include Unreadable-0.pdf')).toBeDisabled();
        await expect(area.getByLabel('Include Unreadable-0.pdf')).not.toBeChecked();
      }
      expect(state.uploads.size).toBe(i);
      await button(area, 'Check files').click();
      await expect(area.locator('canvas[data-rendered-page="1"]')).toBeVisible();
      await area
        .getByRole('checkbox', { name: new RegExp('I reviewed ' + item.code + ' revision A') })
        .check();
      await button(area, 'Review selected').click();
      await button(area, 'Approve 1 revision').click();
      await expect(area).toContainText('1 approved and verified');
      expect(state.saved).toHaveLength(i);
      await button(area, 'Review procedure drafts').click();
      if (!i) await expect(area).toContainText('7 files excluded');
      await button(area, 'Check approval rules').click();
      await area
        .getByRole('checkbox', {
          name: new RegExp('I checked the original and wording for ' + item.code),
        })
        .check();
      await button(area, 'Send 1 draft for review').click();
      await expect(area).toContainText('Draft saved · ' + item.code + ' revision 1');
      await button(area, 'Finish this group').click();
    }
    await expect(area).toContainText('9 of 9 files processed · 2 drafts sent for review');
    await area.getByText('Review saved and skipped IDs').click();
    await expect(area).toContainText('WI-120 · No draft sent in this import');
    expect([...state.uploads.keys()]).toEqual(['WI-004', 'WI-005']);
    expect(state.saved.map((row) => row.content.steps[0].document_source)).toEqual([
      source,
      { ...source, code: 'WI-005', sha256: otherHash },
    ]);
  });

  test('Manual import · matches local CSV and PDF, then reviews a controlled original and a separate draft @unattended', async ({
    page,
  }) => {
    const state = await fixture(page, 'supervisor');
    const area = page.locator('.lean-area');
    await button(area, 'Browse folders').click();
    await expect(button(area, 'Export all')).toBeVisible();
    await button(area, 'Import manuals').click();
    await expect(area).toContainText('Practice mark');
    await area.getByLabel('Manual files').setInputFiles({ ...original, name: 'Practice.pdf' });
    await area
      .getByLabel('Matching spreadsheet')
      .setInputFiles({ name: 'list.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await button(area, 'Review file matches').click();
    await expect(area).toContainText('WI-004 · Rev A');
    await button(area, 'Prepare this group').click();
    expect(state.uploaded).toBe('');
    await button(area, 'Check files').click();
    await expect(area.locator('canvas[data-rendered-page="1"]')).toBeVisible();
    await area.getByRole('checkbox', { name: /I reviewed WI-004 revision A/ }).check();
    await button(area, 'Review selected').click();
    await button(area, 'Approve 1 revision').click();
    await expect(area).toContainText('1 approved and verified');
    expect(state.saved).toHaveLength(0);
    await button(area, 'Review procedure drafts').click();
    await expect(area.getByLabel('Expected result · WI-004')).toHaveValue('12.50 mm');
    await button(area, 'Check approval rules').click();
    await area
      .getByRole('checkbox', { name: /I checked the original and wording for WI-004/ })
      .check();
    await button(area, 'Send 1 draft for review').click();
    await expect(area).toContainText('Draft saved · WI-004 revision 1');
    expect(state.saved).toMatchObject([
      {
        expected_revision: '0',
        expected_status: null,
        content: {
          procedure_id: 'WI-004',
          paper: { brand: { name: 'Practice mark' } },
          steps: [{ document_source: source, expected: '12.50 mm' }],
        },
      },
    ]);
  });

  test('Manual reader · shares only a private current link and recovers if clipboard access is refused @unattended', async ({
    page,
  }) => {
    await fixture(page, 'reader');
    const area = page.locator('.lean-area');
    await button(area, 'Verify clip spacing').click();
    await area.getByText('Staff manual link', { exact: true }).click();
    const input = area.getByRole('textbox', { name: 'Staff manual link' });
    await expect(input).toHaveValue(
      /^https:\/\/practice\.invalid\/training\/#manual=[A-Z0-9._-]+$/,
    );
    const url = await input.inputValue();
    expect(url).not.toContain(sha256);
    await expect(area.getByLabel('Current approved manual for staff')).toBeVisible();
    await page.evaluate(() => {
      let first = true;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            if (first) {
              first = false;
              throw Error('Access denied');
            }
            document.body.dataset.testStaffCopy = text;
          },
        },
      });
    });
    await button(area, 'Copy staff link').click();
    await expect(area).toContainText('Select the link and copy it from this field.');
    await input.focus();
    expect(
      await input.evaluate((node: HTMLInputElement) =>
        node.value.slice(node.selectionStart!, node.selectionEnd!),
      ),
    ).toBe(url);
    await button(area, 'Copy staff link').click();
    await expect(area).toContainText('Link copied.');
    await expect(page.locator('body')).toHaveAttribute('data-test-staff-copy', url);
  });

  test('Manual reader · opens only a current explicit grant and checks the grant again on reopen @unattended', async ({
    page,
  }) => {
    const state = await fixture(page, 'reader');
    const area = page.locator('.lean-area');
    await expect(button(area, 'New procedure')).toHaveCount(0);
    await expect(button(area, 'Company mark')).toHaveCount(0);
    await button(area, 'Verify clip spacing').click();
    await expect(area.getByRole('region', { name: 'Controlled document sources' })).toHaveCount(0);
    await button(area, 'Open approved manual').click();
    await expect(area.locator('canvas[data-rendered-page="1"]')).toBeVisible();
    const reads = state.requests;
    expect(reads).toBeGreaterThan(0);
    await button(area, 'Close manual').click();
    state.grant = false;
    await button(area, 'Open approved manual').click();
    await expect(area).toContainText('The published manual or your access changed.');
    await expect(area.locator('canvas[data-rendered-page="1"]')).toHaveCount(0);
    expect(state.requests).toBe(reads);
  });

  test('Manual reader · ordinary private source information never offers a file to an operator @unattended', async ({
    page,
  }) => {
    const state = await fixture(page, 'private');
    const area = page.locator('.lean-area');
    await button(area, 'Verify clip spacing').click();
    await expect(area.getByRole('heading', { name: 'Verify clip spacing' })).toBeVisible();
    await expect(button(area, 'Open approved manual')).toHaveCount(0);
    await expect(area.getByText('Staff manual link', { exact: true })).toHaveCount(0);
    await expect(button(area, 'View saved page')).toHaveCount(0);
    await expect(area).not.toContainText(sha256);
    expect(state.requests).toBe(0);
  });
}
