import { expect, test, type Page } from '@playwright/test';
import type { SkillsUpload } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';

function certificate(name: string, text: string) {
  const stream = 'BT /F1 13 Tf 22 100 Td (' + text + ') Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 348 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
  ];
  let pdf = '%PDF-1.4\n';
  let xref = 'xref\n0 6\n0000000000 65535 f \n';
  for (const [i, value] of objects.entries()) {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += String(i + 1) + ' 0 obj\n' + value + '\nendobj\n';
  }
  pdf += xref + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n';
  return { name, mimeType: 'application/pdf', buffer: Buffer.from(pdf) };
}
const day = '2026-12-24';
const now = day + 'T14:35:40Z';
const files = [
  certificate('E-18__GAUGE.pdf', 'Sam | E-18 | Verify slot | Dec 24, 2026'),
  certificate('external.pdf', 'Sam | E-19 | Verify slot | Dec 24, 2026'),
  certificate('copy.pdf', 'Sam | E-18 | Verify slot | Dec 24, 2026'),
  { name: 'bad.pdf', mimeType: 'application/pdf', buffer: Buffer.from('wrong') },
  certificate('E-20__GAUGE.pdf', 'Already on file'),
];
export async function certificatePractice(page: Page, dropReceipt = false) {
  const writes: { command: string; upload: SkillsUpload }[] = [];
  const read: string[] = [];
  const links = new Map<string, SkillsUpload>();
  const people = ['E-18', 'E-19', 'E-20'].map((employee_id, i) => ({
    target: {
      employee_id,
      employee: i === 2 ? 'Lee' : 'Sam',
      station: 'Assembly',
      shift: 'Day',
      skill_id: 'GAUGE',
      skill: 'Verify slot',
      level: 3,
    },
    version: '2',
    level: 3,
    assessed_on: day,
    expires_on: null,
    current_revision: null,
    assessed_revision: null,
    reverify_since: null,
    gaps: [],
  }));
  let first = true;
  await pilotFor(page, ['skills']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const { expected_context: context, ...body } = JSON.parse(raw);
    const ok = (data: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, ...data },
    });
    if (path === '/lean/skills')
      return ok({
        today: day,
        items: people.filter((row) => !body.search || row.target.employee_id.includes(body.search)),
        next_offset: null,
      });
    const employee = body.employee_id;
    const row = people.find((item) => item.target.employee_id === employee);
    const linked = links.get(employee);
    if (path === '/lean/skill-history' && row)
      return ok({
        today: day,
        next_offset: null,
        events: [
          {
            target: row.target,
            version: '2',
            recorded_by: context.actor_sid,
            recorded_by_name: 'Supervisor',
            recorded_at: now,
            assessment: {
              kind: 'certificate',
              evidence: 'Practical check',
              level: 3,
              assessed_on: day,
              ...(employee === 'E-20'
                ? {
                    certificate: {
                      media_type: 'application/pdf',
                      byte_length: 8,
                      sha256: '0'.repeat(64),
                    },
                  }
                : {}),
            },
            ...(linked
              ? {
                  certificate_addendum: {
                    file: linked.file,
                    uploaded_at: now,
                    uploaded_by: context.actor_sid,
                    uploaded_by_name: 'Sam Supervisor',
                  },
                }
              : {}),
          },
        ],
      });
    if (path === '/lean/skills-upload' && command && row) {
      writes.push({ command, upload: body });
      if (
        body.expected_version !== '2' ||
        body.assessment_version !== '2' ||
        body.skill_id !== 'GAUGE' ||
        body.offset !== 0 ||
        body.data_base64 !== files[employee === 'E-18' ? 0 : 1].buffer.toString('base64') ||
        (linked && linked.upload_id !== body.upload_id) ||
        (!dropReceipt && employee === 'E-19' && writes.length === 2)
      )
        return { status: 409, data: { error: 'skills_file' } };
      links.set(employee, body);
      if (dropReceipt && first) {
        first = false;
        return { status: 502, data: { error: 'unavailable' } };
      }
      return ok({
        outcome: 'saved',
        reference: body.upload_id,
        revision: String(body.file.byte_length),
      });
    }
    if (path === '/lean/skills-file' && body.version === '2' && linked) {
      read.push(employee);
      return ok({ ...body, file: linked.file, data_base64: linked.data_base64 });
    }
    throw new Error('Unexpected certificate path ' + path);
  });
  await home(page);
  const area = page.locator('.lean-area');
  const item = (i: number) => area.getByRole('article', { name: files[i].name, exact: true });
  const attach = area.getByRole('button', { name: /^Attach reviewed PDFs/ });
  return { area, item, writes, read, attach, files };
}

async function visit(page: Page, dropReceipt = false) {
  const fixture = await certificatePractice(page, dropReceipt);
  await nav(page, 'Skills').click();
  await button(fixture.area, 'Upload certificates').click();
  await fixture.area.locator('input[type=file]').setInputFiles(dropReceipt ? [files[0]] : files);
  return fixture;
}

test('Skills certificate batch · review same-name records, preview and retry only an unresolved PDF @skills-walkthrough', async ({
  page,
}) => {
  const { area, item, writes, read, attach } = await visit(page);
  await expect(item(4)).toContainText('Certificate already on file');
  await expect(item(0)).toContainText('Sam · E-18');
  await expect(item(1)).toContainText('No match');
  await expect(item(2)).toContainText('Duplicate PDF');
  await expect(item(3)).toContainText('Invalid PDF');
  await expect(attach).toBeDisabled();
  await button(item(0), 'Review PDF').click();
  await expect(item(0).locator('canvas').first()).toBeVisible();
  await button(item(0), 'Close').click();
  await item(0).getByRole('checkbox', { name: 'Reviewed' }).check();
  await button(item(1), 'Choose a training record').click();
  await item(1).getByRole('searchbox').fill('E-19');
  await item(1)
    .getByRole('button', { name: /Sam.*E-19/ })
    .click();
  await expect(item(1)).toContainText('Sam · E-19');
  await item(1).getByRole('checkbox', { name: 'Reviewed' }).check();
  await expect(attach).toContainText('2');
  expect(writes).toHaveLength(0);
  await attach.click();
  await expect(item(0)).toContainText('Attached');
  await expect(item(1)).toContainText('Check the file and retry');
  await expect(attach).toContainText('1');
  await attach.click();
  await expect(item(1)).toContainText('Attached');
  await expect(attach).toBeDisabled();
  expect(writes.map(({ upload }) => upload.employee_id)).toEqual(['E-18', 'E-19', 'E-19']);
  expect(writes[2].upload.upload_id).toBe(writes[1].upload.upload_id);
  expect(read).toEqual(['E-18', 'E-19']);
  expect(JSON.stringify(writes)).not.toContain('external.pdf');
  await button(area, 'Back').click();
  for (const id of ['E-18', 'E-19']) {
    await area.getByRole('row').filter({ hasText: id }).locator('.skills-cell').click();
    await expect(area.getByText(/Uploaded by Sam Supervisor/)).toBeVisible();
    await button(area, 'View certificate').click();
    await expect(area.locator('.cd-preview canvas').first()).toBeVisible();
    await button(area, 'Back').click();
  }
  expect(read).toEqual(['E-18', 'E-19', 'E-18', 'E-19']);
});

test('Skills certificate batch · a missed receipt resumes the original mapping and verifies bytes without a third write @skills-walkthrough', async ({
  page,
}) => {
  const { area, item, writes, read, attach } = await visit(page, true);
  await item(0).getByRole('checkbox', { name: 'Reviewed' }).check();
  await attach.click();
  await button(area, 'Verify original save').click();
  await button(area, 'Continue').click();
  await expect(item(0)).toContainText('Sam · E-18');
  await attach.click();
  await expect(item(0)).toContainText('Attached');
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(read).toEqual(['E-18']);
});
