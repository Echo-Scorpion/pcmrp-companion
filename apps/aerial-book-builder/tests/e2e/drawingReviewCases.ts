import { expect, test, type Page } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';
import { practiceVault } from './vaultCases';
import type { DrawingReference, DrawingRelease } from '../../src/service/generated/types.gen';

declare global {
  interface Window {
    __drawingPublication?: 'none' | 'approved' | 'published' | 'superseded';
  }
}

export async function drawingReviewExample(
  page: Page,
  publication: Window['__drawingPublication'] = 'published',
) {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate((initial) => {
    window.__drawingPublication = initial;
    const context = {
      actor_sid: 'S-1-5-21-1-2-3-1001',
      instance_id: '11111111-1111-4111-8111-111111111111',
    };
    const library = window.__libraryScenario;
    library.filenames = { 11: 'FAB-001 B.pdf', 12: 'FAB-001 C.pdf', 104: 'Other drawing.pdf' };
    const b = {
      generation_id: library.generation,
      resource_id: '22222222-2222-4222-8222-222222222222',
      item_id: 'item-11',
      sha256: 'c'.repeat(64),
      byte_length: library.byteLength,
      filename: 'FAB-001 B.pdf',
      page_count: 2,
    };
    const c = {
      ...b,
      generation_id: 'e'.repeat(64),
      item_id: 'item-12',
      sha256: '8'.repeat(64),
      filename: 'FAB-001 C.pdf',
    };
    const basis = {
      description: 'Mounting bracket',
      source_revision: 'R1',
      bom_revision: 'R1.1',
      effective_date: '2025-12-07',
      serial_scope: '500-525',
    };
    const edition = { part_number: 'FAB-001', drawing_number: 'D-07', drawing_revision: 'B' };
    const token = () =>
      (window.__drawingPublication === 'none'
        ? '1'
        : window.__drawingPublication === 'approved'
          ? '2'
          : '3'
      ).repeat(64);
    const ok = (result: unknown) => ({
      status: 200,
      data: { contract: 'companion-v1', context, result },
    });
    window.__bomService = async (path, body, commandId) => {
      const { query, command } = JSON.parse(body);
      const mode = window.__drawingPublication;
      const current = mode === 'superseded' ? c : b;
      const release: DrawingRelease = {
        ...edition,
        original: current,
        drawing_revision: mode === 'superseded' ? 'C' : 'B',
        basis,
        approved_at: '2026-12-01T12:00:00Z',
        published_at: mode === 'approved' ? null : '2026-12-02T08:00:00Z',
        print_basis: 'multiple_matches',
      };
      if (query?.action === 'drawing_review') {
        const canDecide = !query.published_only && query.part_number === edition.part_number;
        const visible =
          mode !== 'none' &&
          query.part_number === edition.part_number &&
          (release.published_at || canDecide);
        return ok({
          action: query.action,
          part_number: query.part_number,
          release: visible ? release : null,
          attention: null,
          review_token: canDecide ? token() : null,
          basis: canDecide ? basis : null,
        });
      }
      if (query?.action === 'drawing_copies') {
        const replacement = { ...edition, drawing_revision: 'C' };
        return ok({
          action: query.action,
          resource_id: query.resource_id,
          generation_id: query.generation_id,
          observed_at: '2026-12-03T07:45:00Z',
          checked_at: '2026-12-03T09:00:00Z',
          rows: query.copies.map((saved: DrawingReference) => ({
            saved,
            filename: saved.item_id === b.item_id ? b.filename : c.filename,
            edition: saved.item_id === b.item_id ? edition : replacement,
            current: c,
            replacement,
            outcome: saved.item_id === b.item_id ? 'superseded' : 'unchanged',
          })),
        });
      }
      if (
        path.endsWith('/command') &&
        commandId &&
        command?.review_token === token() &&
        command.part_number === edition.part_number &&
        command.reason
      ) {
        const receipt = (status: string) =>
          ok({ action: command.action, status, parents: [edition.part_number] });
        if (
          command.action === 'approve_drawing' &&
          command.drawing_number === 'D-07' &&
          command.drawing_revision === 'B' &&
          command.original.item_id === b.item_id
        ) {
          window.__drawingPublication = 'approved';
          return receipt('approved');
        }
        if (
          command.action === 'publish_drawing' &&
          mode === 'approved' &&
          command.original.item_id === b.item_id
        ) {
          window.__drawingPublication = 'published';
          return receipt('published');
        }
        if (command.action === 'withdraw_drawing' && mode === 'published') {
          window.__drawingPublication = 'none';
          return receipt('withdrawn');
        }
      }
      return { status: 409, data: { error: 'stale_bom' } };
    };
  }, publication);
}

test('Published drawings are separate from Vault and hide an unpublished original @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 780, height: 650 });
  await drawingReviewExample(page, 'approved');
  await openServiceWorkflow(page, 'Vault');
  await page.getByRole('button', { name: 'Published drawings' }).click();
  const part = page.getByRole('textbox', { name: 'Part number', exact: true });
  await part.fill('fab-001');
  await part.press('Enter');
  await expect(page.getByText('No published drawing available for FAB-001.')).toBeVisible();
  await expect(page.getByText(/FAB-001 B\.pdf/)).toHaveCount(0);
  await page.evaluate(() => {
    window.__drawingPublication = 'published';
  });
  await part.press('Enter');
  await expect(page.getByText('Published · D-07 · Rev B')).toBeVisible();
  await page.getByRole('button', { name: 'View published PDF' }).click();
  await expect(page.getByRole('img', { name: 'FAB-001 B.pdf, page 1' })).toHaveAttribute(
    'data-rendered-page',
    '1',
  );
  await page.evaluate(() => {
    window.__drawingPublication = 'none';
  });
  await page.getByRole('button', { name: 'Keep offline' }).click();
  await expect(page.getByText('No published drawing available for FAB-001.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'FAB-001 B.pdf, page 1' })).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some(
        ({ method, params }) =>
          method === 'service.engineering.vault' ||
          method === 'service.drawing.download' ||
          params.path === '/library/query',
      ),
    ),
  ).toBe(false);
});

test('Drawing approval distinguishes candidates, publication and withdrawal @unattended', async ({
  page,
}) => {
  await drawingReviewExample(page, 'none');
  await openServiceWorkflow(page, 'Drawings');
  await page.getByRole('textbox', { name: 'Search drawing filenames' }).fill('FAB-001');
  await page.getByRole('button', { name: /FAB-001 B.pdf/ }).click();
  await expect(page.getByRole('img', { name: 'FAB-001 B.pdf, page 1' })).toHaveAttribute(
    'data-rendered-page',
    '1',
  );
  await page.getByRole('textbox', { name: 'Check part' }).fill('FAB-001');
  await page.getByRole('button', { name: 'Check revision' }).click();
  const summary = page.locator('.drawing-review-summary summary');
  await expect(summary).toContainText('No visible approval');
  await summary.click();
  await page.getByRole('button', { name: 'Review selected PDF' }).click();
  await page.getByRole('textbox', { name: 'Drawing number' }).fill('D-07');
  await page.getByRole('textbox', { name: 'Drawing revision' }).fill('B');
  async function decide(label: string) {
    await page.getByRole('textbox', { name: 'Reason' }).fill('Checked the controlled original');
    await page.getByRole('checkbox', { name: /I checked the part/ }).check();
    await page.getByRole('button', { name: label, exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Reason' })).toHaveCount(0);
  }
  await decide('Approve drawing');
  await expect(summary).toContainText('Approved original · Rev B');
  await summary.click();
  await expect(page.getByText('Approved · unpublished · D-07 · Rev B')).toBeVisible();
  await expect(page.getByText(/Several files match the part number/)).toBeVisible();
  await page.getByRole('button', { name: 'Review publication' }).click();
  await decide('Publish drawing');
  await summary.click();
  await expect(page.getByText('Published · D-07 · Rev B')).toBeVisible();
  await page.getByRole('button', { name: /FAB-001 C.pdf/ }).click();
  await expect(summary).toContainText('Selected PDF is a candidate');
  await page.getByRole('button', { name: 'View approved PDF' }).click();
  await expect(summary).toContainText('Approved original · Rev B');
  await page.getByRole('button', { name: 'Review withdrawal' }).click();
  await decide('Withdraw drawing');
  await expect(summary).toContainText('No visible approval');
});

test('Saved drawings keep B until a reader explicitly saves C separately @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 780, height: 650 });
  await drawingReviewExample(page);
  await openServiceWorkflow(page, 'Drawings');
  await page.getByRole('button', { name: /FAB-001 B.pdf/ }).click();
  await page.getByRole('button', { name: 'Keep offline' }).click();
  await expect(page.getByRole('button', { name: 'Saved offline' })).toBeVisible();
  await page.evaluate(() => {
    window.__libraryScenario.generation = 'e'.repeat(64);
    window.__drawingPublication = 'superseded';
  });
  await page.getByRole('button', { name: 'Saved copies' }).click();
  const panel = page.getByRole('region', { name: 'Saved drawing review' });
  await expect(panel.getByText('D-07 · Rev B')).toBeVisible();
  await expect(panel.getByText('D-07 · Rev C')).toBeVisible();
  await expect(panel.getByText(/Last successful check/)).toBeVisible();
  const downloads = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter((row) => row.method === 'service.drawing.download')
        .map((row) => row.params.item_id),
    );
  expect(await downloads()).toEqual(['item-11']);
  await panel.getByRole('button', { name: 'Keep revision C' }).click();
  await expect(panel.getByText('Already saved on this device')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Open saved original' })).toHaveCount(2);
  expect(await downloads()).toEqual(['item-11', 'item-12']);
  await panel.getByRole('button', { name: 'Open saved original' }).first().click();
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.find((r) => r.method === 'service.drawing.open')?.params.item_id,
    ),
  ).toBe('item-11');
  await page.evaluate(() => {
    window.__inventoryScenario.offline = true;
  });
  await panel.getByRole('button', { name: 'Check again' }).click();
  await expect(panel.getByText(/Could not check this device/)).toBeVisible();
  await expect(panel.getByText(/Last successful check/)).toBeVisible();
  await expect(panel.getByText(/Already saved/)).toHaveCount(0);
});

export async function vaultDrawingExample(page: Page) {
  await practiceVault(page);
  await drawingReviewExample(page);
  await page.evaluate(() => {
    const vault = window.__vaultFixture!;
    type FileVersion = { master: string; version: number; revision: string };
    window.__vaultFixture = async (params) => {
      const response = (await vault(params)) as {
        files?: FileVersion[];
        detail?: {
          subject: FileVersion;
          links: { subject?: FileVersion }[];
          properties: unknown[];
          more?: string;
        };
      };
      // The drawing link, the opened model and its history must agree about
      // the version and revision of the same saved iteration.
      const version = (file: FileVersion) =>
        file.master !== '301'
          ? file
          : file.version === 6
            ? { ...file, version: 8, revision: 'B' }
            : { ...file, version: 9, revision: 'C' };
      if (response.files) response.files = response.files.map(version);
      const { detail } = response;
      if (!detail) return response;
      detail.subject = version(detail.subject);
      detail.links = detail.links.map((link) =>
        link.subject ? { ...link, subject: version(link.subject) } : link,
      );
      if (detail.subject.master === '301' && params.section === 'properties') {
        delete detail.more;
        detail.properties = [
          {
            id: '11',
            name: 'Part Number',
            type: 'text',
            system: false,
            status: 'value',
            value: 'FAB-001',
          },
          {
            id: '12',
            name: 'Drawing Number',
            type: 'text',
            system: false,
            status: 'value',
            value: 'D-07',
          },
        ];
      }
      return response;
    };
  });
}

test('Vault compares version 9 and version 8 locally with an explicit Companion part @unattended', async ({
  page,
}) => {
  await vaultDrawingExample(page);
  await openServiceWorkflow(page, 'Vault');
  await page.getByRole('button', { name: 'Sign in with Autodesk' }).click();
  await page.getByRole('searchbox', { name: 'Search Vault' }).fill('valve');
  await page.getByRole('button', { name: 'CAB VALVE.ipt', exact: true }).first().click();
  const panel = page.getByRole('complementary', { name: 'File details' });
  const compare = async (version: number) => {
    await panel.getByRole('button', { name: 'Inspect version ' + version }).click();
    await panel.getByText('Compare with Companion', { exact: true }).click();
    const field = panel.getByRole('textbox', { name: 'Companion part number' });
    await field.fill('FAB-001');
    await field.press('Enter');
    await expect(panel.getByText('Vault · Version ' + version)).toBeVisible();
  };
  await compare(9);
  await expect(panel.getByText('Different revision')).toBeVisible();
  await panel.getByRole('tab', { name: 'Versions' }).click();
  await compare(8);
  await expect(panel.getByText('Revision matches the Companion drawing')).toBeVisible();
  const queries = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((r) => r.params.path === '/engineering/bom/workspace')
      .map((r) => JSON.parse(r.params.body)),
  );
  const expected = {
    query: { action: 'drawing_review', part_number: 'FAB-001', published_only: false },
  };
  expect(queries).toEqual([expected, expected]);
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some((r) => r.method.startsWith('service.drawing.')),
    ),
  ).toBe(false);
});
