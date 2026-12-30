import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type {
  ControlledDocumentApproval,
  ControlledQuery,
  ControlledUpload,
} from '../../src/service/generated/types.gen';
import { drawing } from './controlledDrawingFixture';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';

const files = [
  { name: 'DW-26-B - Guide plate.pdf', mimeType: 'application/pdf', buffer: drawing() },
  {
    name: 'CHK-31 - Stop mark - rev 02.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
      'base64',
    ),
  },
];
const reason = 'Checked the new plate and stop mark against the approved setup.';

async function fixture(page: Page) {
  const uploads = new Map<string, ControlledUpload>();
  const approvals: { commandId: string; body: string }[] = [];
  const saved = new Map<string, ControlledDocumentApproval>();
  await page.exposeFunction(
    '__controlledBatch',
    (path: string, body: string, commandId: string) => {
      const { expected_context: context, code } = JSON.parse(body) as ControlledQuery;
      const reply = (value: object, status = 200) => ({
        status,
        headers: { 'content-type': 'application/json' },
        bodyBase64: Buffer.from(
          JSON.stringify({ context, contract: 'companion-v1', ...value }),
        ).toString('base64'),
      });
      function record(entry: ControlledDocumentApproval) {
        const {
          code,
          title,
          kind,
          label,
          reason,
          scope,
          organization,
          source,
          reference,
          source_version,
          instructions,
        } = entry;
        const file = uploads.get(entry.upload_id!)!.file;
        const definition = {
          file,
          pages: file.media_type === 'image/png' ? 1 : 2,
          fields: [],
          organization,
          instructions,
          source,
          reference,
          source_version,
        };
        return {
          publication: {
            code,
            title,
            kind,
            label,
            reason,
            scope,
            revision: '1',
            latest_revision: '1',
            latest_label: label,
            approved: { sid: context.actor_sid, name: 'Lee', at: '2026-12-21T14:00:00Z' },
            status: 'current',
            withdrawn: null,
            withdrawal_reason: null,
          },
          definition,
          link: null,
          entry: null,
          card: {
            ...definition,
            work_count: 0,
            review_due: false,
            field_count: 0,
            field_labels: [],
          },
        };
      }
      if (path === '/documents/list')
        return reply({
          items: Array.from(saved.values())
            .filter((entry) => !code || entry.code === code)
            .map(record),
          next_offset: null,
        });
      if (path === '/documents/detail' && code && saved.has(code))
        return reply(record(saved.get(code)!));
      if (path === '/documents/upload') {
        const upload = JSON.parse(body) as ControlledUpload;
        const file = files.find((f) => f.mimeType === upload.file.media_type);
        if (
          !commandId ||
          !file ||
          upload.offset !== 0 ||
          upload.data_base64 !== file.buffer.toString('base64') ||
          upload.file.byte_length !== file.buffer.length ||
          upload.file.sha256 !== createHash('sha256').update(file.buffer).digest('hex')
        )
          throw new Error('Unexpected batch upload');
        uploads.set(upload.upload_id, upload);
        return reply({ upload_id: upload.upload_id, received: file.buffer.length });
      }
      if (path === '/documents/approve' && code) {
        const entry = JSON.parse(body) as ControlledDocumentApproval;
        if (
          !commandId ||
          !entry.confirmed ||
          entry.expected_revision !== '0' ||
          entry.reason !== reason ||
          entry.organization?.folder !== 'Press setup' ||
          entry.sha256 !== uploads.get(entry.upload_id!)?.file.sha256
        )
          throw new Error('Wrong original or unreviewed request');
        approvals.push({ commandId, body });
        saved.set(code, entry);
        // The second approval succeeded but its receipt did not reach the desktop.
        if (approvals.length === 2) return reply({ error: 'capacity' }, 503);
        return reply({ code, revision: '1' });
      }
      throw new Error('Unexpected document action ' + path);
    },
  );
  await page.addInitScript(() => {
    if (window !== window.top) return;
    window.addEventListener(
      'DOMContentLoaded',
      () => {
        type Request = { method: string; params: Record<string, string> };
        const test = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (command: string, request: Request) => Promise<unknown> };
          __controlledBatch: (path: string, body: string, commandId?: string) => Promise<unknown>;
        };
        const ipc = test.__TAURI_INTERNALS__;
        const original = ipc.invoke.bind(ipc);
        ipc.invoke = (command, request) => {
          if (
            command === 'sidecar_call' &&
            request?.method === 'service.http' &&
            request.params.path.startsWith('/documents/')
          )
            return test.__controlledBatch(
              request.params.path,
              request.params.body,
              request.params.commandId,
            );
          return original(command, request);
        };
      },
      { once: true },
    );
  });
  return { uploads, approvals, saved };
}

test('Controlled Documents checks every original and recovers one interrupted approval @unattended', async ({
  page,
}) => {
  await pilotFor(page, ['documents']);
  const batch = await fixture(page);
  await home(page);
  await nav(page, 'Documents').click();
  const desk = page.locator('.cd-workspace');
  await button(desk, 'Add several documents').click();
  const input = desk.getByLabel('Choose files');
  await input.setInputFiles(files);
  const confirmation = desk.getByRole('checkbox', { name: /I reviewed/ });
  await expect(desk.getByLabel('Document number *')).toHaveValue('DW-26');
  await desk.locator('summary').filter({ hasText: 'Shared details' }).click();
  await desk.getByLabel('Shared folder').fill('Press setup');
  await desk.getByLabel('Shared reason for approval').fill(reason);
  await button(desk, 'Apply to selected').click();
  await button(desk, 'Check files').click();
  await expect(desk.getByText('1 of 2 pages displayed')).toBeVisible();
  await expect(confirmation).toBeDisabled();
  await button(desk, 'Zoom in').click();
  await expect(confirmation).toBeDisabled();
  await button(desk, 'Next drawing page').press('Enter');
  await expect(desk.getByText('2 of 2 pages displayed')).toBeVisible();
  await confirmation.check();
  await desk.getByLabel('Title *', { exact: true }).fill('Guide plate with stop mark');
  await expect(confirmation).not.toBeChecked();
  await confirmation.check();
  await button(desk, 'Next file').click();
  await expect(desk.getByRole('img', { name: files[1].name })).toBeVisible();
  await expect(desk.getByLabel('Revision label *')).toHaveValue('02');
  await confirmation.check();
  await button(desk, 'Review selected').click();
  await expect(desk.getByRole('region', { name: 'Selected revisions' })).toContainText(
    'Guide plate with stop mark',
  );
  expect(batch.approvals).toHaveLength(0);
  await button(desk, 'Approve 2 revisions').click();
  await expect(desk.getByText('1 approved and verified')).toBeVisible();
  await button(desk, 'Retry this approval').click();
  await expect(desk.getByText('2 approved and verified')).toBeVisible();
  expect(batch.approvals).toHaveLength(3);
  expect(batch.approvals[2]).toEqual(batch.approvals[1]);
  expect(batch.approvals[0].commandId).not.toBe(batch.approvals[1].commandId);
  expect(batch.saved.get('CHK-31')?.kind).toBe('checklist');
  await button(desk, 'Back to library').click();
  await button(desk, 'Add several documents').click();
  await input.setInputFiles(files);
  await button(desk, 'Check files').click();
  await expect(button(desk, 'Open existing revision')).toBeVisible();
  await expect(button(desk, 'Review selected')).toBeDisabled();
  expect(batch.uploads.size).toBe(2);
  expect(batch.approvals).toHaveLength(3);
});
