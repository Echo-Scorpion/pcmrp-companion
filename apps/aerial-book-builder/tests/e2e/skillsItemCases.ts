import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { SkillsItemLink, SkillsItemSave } from '../../src/service/generated/types.gen';
import { documentLessonFile, installDocumentLessonFixture } from './guideDocumentsFixture';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';

const today = '2026-12-25';
const skill = { skill_id: 'CHECK', skill: 'Check spacer thickness' };
const procedure = { procedure_id: 'INS-4', revision: '2' };
const original = documentLessonFile().buffer;
const manual = {
  code: 'DRAW-4',
  revision: '3',
  sha256: createHash('sha256').update(original).digest('hex'),
};
const file = { media_type: 'application/pdf', sha256: manual.sha256, byte_length: original.length };
const publication = {
  kind: 'drawing',
  code: manual.code,
  revision: manual.revision,
  label: 'C',
  title: 'Spacer dimensions',
  latest_revision: manual.revision,
  latest_label: 'C',
  status: 'current',
  withdrawn: null,
};
const preview = 'b'.repeat(64);

async function fixture(page: Page, withDocuments: boolean) {
  await pilotFor(
    page,
    withDocuments ? ['skills', 'procedures', 'documents'] : ['skills', 'procedures'],
  );
  const state: { busy: boolean; bytes: number; writes: SkillsItemSave[] } = {
    busy: false,
    bytes: 0,
    writes: [],
  };
  if (withDocuments)
    await installDocumentLessonFixture(page, (path, raw, id) => {
      const request = JSON.parse(raw);
      const reply = (fields: object) => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        bodyBase64: Buffer.from(
          JSON.stringify({
            contract: 'companion-v1',
            context: request.expected_context,
            ...fields,
          }),
        ).toString('base64'),
      });
      if (id) throw Error('Training cannot publish a file');
      if (path === '/documents/list' && request.state === 'current')
        return reply({ items: [{ publication, link: null }], next_offset: null });
      if (request.code !== manual.code || request.revision !== manual.revision)
        throw Error('Wrong document');
      if (path === '/documents/detail')
        return reply({ publication, definition: { file, pages: 1 }, link: null, entry: null });
      if (path === '/documents/content' && request.sha256 === manual.sha256) {
        state.bytes++;
        return reply({
          code: manual.code,
          revision: manual.revision,
          file,
          data_base64: original.toString('base64'),
        });
      }
      throw Error('Unexpected document request');
    });
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    const { expected_context: context, ...body } = JSON.parse(raw);
    const ok = (fields: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, today, ...fields },
    });
    if (path === '/lean/skills') return ok({ items: [], next_offset: null });
    if (path === '/lean/skills-mine') return ok({ linked: false, targets: [], assignments: [] });
    if (path === '/lean/skills-courses') return ok({ catalog: [], selected: null, skills: [] });
    if (path === '/lean/procedures' && body.show === 'approved')
      return ok({
        items: [{ ...procedure, title: 'Inspect spacer', status: 'approved' }],
        next_offset: null,
      });
    if (path === '/lean/skills-matrices' && body.training_items) {
      const link = state.writes[0]?.link;
      return ok({
        training_items: [
          {
            ...skill,
            active_targets: 2,
            course_id: 'FIRST',
            title: 'First shift',
            revision: link ? '2' : '1',
            check: 'trainer',
            level: 3,
            procedure_id: link?.procedure?.procedure_id ?? null,
            procedure_revision: link?.procedure?.revision ?? null,
            manual: link?.manual,
          },
        ],
        next_offset: null,
      });
    }
    if (path === '/lean/skills-matrices' && body.link_preview) {
      const link = body.link_preview as SkillsItemLink;
      return ok({
        link_preview: {
          link,
          targets: 2,
          assessed: 1,
          open_assignments: state.busy ? 1 : 0,
          preview,
          courses: [{ course_id: 'FIRST', title: 'First shift', revision: '1' }],
        },
      });
    }
    if (path === '/lean/skills-item' && id && body.preview === preview && !state.busy) {
      state.writes.push(JSON.parse(raw));
      return ok({
        outcome: 'saved',
        reference: skill.skill_id,
        revision: body.link.manual?.revision ?? body.link.procedure.revision,
      });
    }
    throw Error('Unexpected training change ' + path);
  });
  await home(page);
  await nav(page, 'Skills').click();
  const area = page.locator('.lean-area');
  await button(area, 'Courses').click();
  await button(area, 'Training items').click();
  await button(area, 'Link material').click();
  return { area, state };
}

test('Skills material · preview an uploaded drawing and preserve existing evidence @skills-walkthrough', async ({
  page,
}) => {
  const { area, state } = await fixture(page, true);
  await area.getByRole('combobox', { name: 'Training material' }).selectOption('manual');
  await expect(area.getByText('Spacer dimensions', { exact: true })).toBeVisible();
  await button(area, 'Review changes').click();
  await expect(area.getByText(/A changed target needs a fresh assessment/)).toBeVisible();
  expect(state.bytes).toBe(0);
  expect(state.writes).toEqual([]);
  await button(area, 'Open approved document').click();
  await expect.poll(() => state.bytes).toBe(1);
  await button(area, 'Link approved material').click();
  await expect(area.getByRole('table', { name: 'Training items' })).toContainText('DRAW-4');
  expect(state.writes.map(({ link, preview }) => ({ link, preview }))).toEqual([
    { link: { ...skill, manual }, preview },
  ]);
});

test('Skills material · stop for an open assignment then review an approved procedure @skills-walkthrough', async ({
  page,
}) => {
  const { area, state } = await fixture(page, false);
  state.busy = true;
  await expect(area.getByRole('option', { name: 'Managed document' })).toHaveCount(0);
  await button(area, 'Review changes').click();
  await expect(area.getByText(/Finish or cancel open assignments/)).toBeVisible();
  await expect(button(area, 'Link approved material')).toHaveCount(0);
  expect(state.writes).toEqual([]);
  await button(area, 'Choose again').click();
  state.busy = false;
  await button(area, 'Review changes').click();
  await button(area, 'Link approved material').click();
  await expect(area.getByRole('table', { name: 'Training items' })).toContainText('INS-4');
  expect(state.writes.map(({ link, preview }) => ({ link, preview }))).toEqual([
    { link: { ...skill, procedure }, preview },
  ]);
});
