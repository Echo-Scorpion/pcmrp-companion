import { expect, test, type Page } from '@playwright/test';
import type {
  ProcedureQuery,
  ProcedureResponse,
  ProceduresResponse,
  SopAccessChange,
  SopAccessQuery,
  SopReadPolicy,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

const child = { procedure_id: 'GAUGE-2', revision: '1' };
const caption = 'The gauge seated against the stop';
const digest = 'c'.repeat(64);

async function visit(page: Page) {
  await pilotFor(page, ['procedures']);
  const base = leanGuideHandler();
  const state = { paused: false, deny: false, latest: '3' };
  const reads: ProcedureQuery[] = [];
  const writes: string[] = [];
  const changes: SopAccessChange[] = [];
  let policy: SopReadPolicy = { groups: [] };
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    if (command) writes.push(path);
    const query: ProcedureQuery = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: query.expected_context, ...data },
    });
    if (path === '/lean/sop-access') {
      const proposed = (JSON.parse(raw) as SopAccessQuery).proposed;
      return reply({
        revision: String(changes.length),
        policy,
        people: [],
        reviewers: [],
        folders: [],
        tags: [],
        changed_at: null,
        changed_by: null,
        reason: null,
        preview: proposed
          ? {
              digest,
              restricted: 0,
              outstanding: 0,
              linked: 0,
              examples: [],
              unmatched: [],
              link_pause_changed: true,
              link_revisions: 3,
              linked_tasks: 5,
              linked_starts: 2,
            }
          : null,
      });
    }
    if (path === '/lean/sop-set-access') {
      const request: SopAccessChange = JSON.parse(raw);
      changes.push(request);
      policy = request.proposed;
      return reply({ revision: '1', outcome: 'sop_configured', reference: 'Procedures' });
    }
    if (path === '/lean/procedures') {
      const result = base(path, raw, command);
      return reply({ ...(result.data as ProceduresResponse), manage_access: true });
    }
    if (path !== '/lean/procedure') return base(path, raw, command);
    reads.push(query);
    const seed = base(path, JSON.stringify({ ...query, procedure_id: 'INS-10' }))
      .data as ProcedureResponse;
    if (query.procedure_id === child.procedure_id) {
      if (state.deny) return { status: 409, data: { error: 'lean_missing' } };
      const selected = {
        ...seed.selected,
        ...child,
        title: 'Set the gauge',
        revision_note: 'Use the left stop',
      };
      const current = { ...selected, revision: '2' };
      return reply({
        ...seed,
        selected,
        current,
        latest: current,
        history: [current, selected],
        content: {
          ...seed.content,
          ...selected,
          translations: [{ ...seed.content.translations![0], title: 'Ajustar el calibrador' }],
        },
      });
    }
    const selected = {
      ...seed.selected,
      revision: state.latest,
      changed_at: '2026-12-20T17:00:00Z',
    };
    const steps = structuredClone(seed.content.steps);
    steps[1].link = child;
    steps[1].photo = {
      mime: 'image/png',
      alt: caption,
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=',
    };
    return reply({
      ...seed,
      selected,
      current: selected,
      latest: selected,
      history: [selected],
      content: { ...seed.content, steps, paper: { full_images: true } },
      links_changed: [{ ...child, revision: '2' }],
      link_review_required: state.paused,
      raised_on: '2024-06-18',
      saved_on: '2026-12-17',
    });
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await expect(button(area, 'Verify clip spacing')).toBeVisible();
  const scan = async () => {
    await area.getByLabel('Scan station code or enter procedure ID').fill('SOP/INS-10');
    await button(area, 'Open procedure').click();
    await area.getByLabel('Job', { exact: true }).fill('J55');
    await button(area, 'Next step').click();
    return area.getByLabel('Step 2 result (mm)');
  };
  return { area, state, reads, writes, changes, scan };
}

test('Procedure publication · stable scan and exact linked reading keep the original work and language @unattended', async ({
  page,
}) => {
  const { area, state, reads, writes, scan } = await visit(page);
  const result = await scan();
  await result.fill('13.2');
  await expect(
    area.getByText('Date raised 2024-06-18 · Revision saved 2026-12-17 · Approved 2026-12-20'),
  ).toBeVisible();
  await expect(area.getByText(/Linked procedure changed.*Revision 2/)).toBeVisible();
  const image = area.locator('.sop-step[data-full-images="true"] .sop-media-box > img');
  await expect(image).toHaveAttribute('alt', caption);
  await expect(image).toHaveCSS('object-fit', 'contain');
  expect(
    await image.evaluate(
      (node) => node.clientWidth > node.closest('.sop-step-body')!.clientWidth * 0.85,
    ),
  ).toBe(true);
  const read = button(area, 'Read here · GAUGE-2 · Revision 1');
  await read.click();
  const reference = area.getByRole('region', { name: 'Reference only · GAUGE-2', exact: true });
  await expect(reference.getByRole('heading', { name: 'Set the gauge' })).toBeVisible();
  await expect(reference.getByText(/Earlier approved instruction. Revision 2/)).toBeVisible();
  await reference.getByLabel('Reference language').selectOption('es');
  await expect(reference.getByRole('heading', { name: 'Ajustar el calibrador' })).toBeVisible();
  await button(area, 'Close reference · GAUGE-2 · Revision 1').click();
  await expect(result).toHaveValue('13.2');
  await expect(area.getByRole('heading', { name: 'Measure the spacing' })).toBeVisible();
  state.deny = true;
  await read.click();
  await expect(reference.getByRole('alert')).toContainText('could not be opened');
  await expect(reference).not.toContainText('Set the gauge');
  expect(reads[0].revision).toBeFalsy();
  const links = reads.filter((q) => q.procedure_id === child.procedure_id);
  expect(links.length).toBeGreaterThanOrEqual(2);
  for (const q of links) {
    expect(q.revision).toBe('1');
    expect(q.job).toBeFalsy();
    expect(q.operation).toBeFalsy();
  }
  expect(writes).toEqual([]);
});

test('Procedure publication · a paused revision keeps the entered answer through refresh @unattended', async ({
  page,
}) => {
  const { area, state, writes, scan } = await visit(page);
  const result = await scan();
  await result.fill('13.2');
  state.paused = true;
  await button(area, 'Refresh').click();
  await expect(area.getByText(/Work paused because a linked instruction changed/)).toBeVisible();
  await expect(result).toHaveValue('13.2');
  await expect(result).toBeDisabled();
  await expect(button(area, 'Record checks')).toBeDisabled();
  state.paused = false;
  await button(area, 'Refresh').click();
  await expect(result).toBeEnabled();
  await expect(result).toHaveValue('13.2');
  expect(writes).toEqual([]);
});

test('Procedure publication · review paused work counts and confirm affected training before saving @unattended', async ({
  page,
}) => {
  const { area, changes, writes } = await visit(page);
  await button(area, 'Access and approval').click();
  await button(area, 'Approval rules').click();
  const choice = area.getByLabel('Pause work when a linked instruction changes');
  await expect(choice).not.toBeChecked();
  await choice.check();
  await button(area, 'Review changes').click();
  await expect(
    area.getByText(/Affected revisions · 3 · Unfinished timed runs · 2 · Open assigned checks · 5/),
  ).toBeVisible();
  await area.getByLabel('Reason for this change').fill('Recheck fixture references first.');
  await expect(button(area, 'Save rules')).toBeDisabled();
  expect(writes).toEqual([]);
  await area.getByLabel('I reviewed how this affects current work and training.').check();
  await button(area, 'Save rules').click();
  await expect(area.getByText('Procedure rules saved.')).toBeVisible();
  expect(writes).toEqual(['/lean/sop-set-access']);
  expect(changes[0]).toMatchObject({
    expected_revision: '0',
    reviewed: digest,
    reviewed_links: true,
    proposed: { pause_changed_links: true },
  });
});
