import { expect, test, type Page } from '@playwright/test';
import type {
  ProcedureQuery,
  ProcedureResponse,
  ProcedureReview,
  ProceduresQuery,
  SaveProcedure,
} from '../../src/service/generated/types.gen';
import { button, nav } from './guideMovie';
import { attachPracticeDiagram, leanGuideHandler, practiceSop } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

const author = { name: 'Robin Lane', sid: 'S-1-5-21-1-2-3-1001' };
const first = { name: 'Jordan Lane', sid: 'S-1-5-21-1-2-3-2099' };
const second = { name: 'Sky Carter', sid: 'S-1-5-21-1-2-3-2098' };
const actors = { author, first, second };
const handover = 'Check the warning against the blue marks in the photo.';

async function handoverPractice(page: Page) {
  const base = leanGuideHandler();
  const saves: SaveProcedure[] = [];
  const reviews: ProcedureReview[] = [];
  const writes: string[] = [];
  const reviewers = [first, second];
  const person = (sid: string) => {
    const found = reviewers.find((candidate) => candidate.sid === sid);
    if (!found) throw Error('Unknown practice reviewer');
    return found;
  };
  await pilotFor(page, ['procedures']);
  // Like courseProcedure.ts, apply the synthetic account after the shared page bootstrap.
  await page.addInitScript((team) => {
    document.addEventListener(
      'readystatechange',
      () => {
        const visit = new URL(location.href).searchParams.get('handover');
        const actor =
          visit === 'first' ? team.first : visit === 'second' ? team.second : team.author;
        window.__inventoryScenario.role = 'Operator';
        window.__serviceContext = { actor_sid: actor.sid };
        const ids = Object.values(team).map((member) => member.sid);
        const settings = window.__pilotSettings!.settings[0];
        settings.members = ids;
        settings.supervisors = ids;
      },
      { once: true },
    );
  }, actors);

  // The existing fixture owns saving, signature counting and the change to current.
  // Supply the named queue and handover metadata that it does not retain.
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const body = JSON.parse(raw);
    if (command) writes.push(path);
    if (path === '/lean/sop-reviewers') {
      return {
        status: 200,
        data: { contract: 'companion-v1', context: body.expected_context, people: reviewers },
      };
    }
    if (path === '/lean/save-procedure') saves.push(body);
    if (path === '/lean/review-procedure') reviews.push(body);
    const result = base(path, raw, command);
    const saved = saves[0];
    if (!saved || result.status !== 200) return result;
    if (path === '/lean/procedures') {
      const { show, expected_context } = body as ProceduresQuery;
      const actor = expected_context.actor_sid;
      const list = result.data as { items: ProcedureResponse['selected'][] };
      if (show === 'contributing' || show === 'mine') {
        list.items = list.items.filter(
          (item) =>
            item.procedure_id === saved.content.procedure_id &&
            item.status !== 'approved' &&
            (show === 'contributing'
              ? saved.handoff?.contributors?.includes(actor)
              : saved.approvers?.[item.approvals] === actor),
        );
      } else list.items = list.items.filter((item) => item.status === 'approved');
    }
    if (
      path === '/lean/procedure' &&
      (body as ProcedureQuery).procedure_id === saved.content.procedure_id
    ) {
      const detail = result.data as ProcedureResponse;
      detail.approvers = saved.approvers?.map(person);
      detail.handoff = {
        contributors: (saved.handoff?.contributors ?? []).map(person),
        ordered: saved.handoff?.ordered ?? false,
        note: saved.handoff?.note ?? null,
        unavailable: [],
      };
      for (const review of detail.reviews) review.reviewer_name = person(review.reviewer).name;
    }
    return result;
  });
  async function visit(who: keyof typeof actors) {
    await page.goto('/?handover=' + who);
    await expect(page.getByRole('status')).toHaveText('Connected');
    await expect(page.getByRole('navigation', { name: 'Workflows' })).toHaveAttribute(
      'data-navigation',
      'side',
    );
    if (who !== 'author') await nav(page, 'Procedures').click();
  }
  return { visit, saves, reviews, writes };
}

test('Handbook · share a draft and collect two ordered reviews on the same revision @help @learn @unattended', async ({
  page,
}) => {
  const { visit, saves, reviews, writes } = await handoverPractice(page);
  const area = page.locator('.lean-area');
  const action = (name: string) => button(area, name);
  const exact = (text: string) => area.getByText(text, { exact: true });
  await visit('author');
  await page.keyboard.press('F1');
  const help = page.getByRole('dialog', { name: 'Documentation & Tutorials' });
  await button(help, 'Handbook').click();
  await help
    .getByRole('searchbox', { name: 'Search guides' })
    .fill('share a draft review in order');
  const title = 'Share a draft and have two supervisors review in order';
  await help.getByRole('listitem').filter({ hasText: title }).getByRole('button').press('Enter');
  await expect(help.getByRole('heading', { name: title })).toBeVisible();
  await help
    .getByRole('combobox', { name: 'Jump to a written step' })
    .selectOption('Follow both signatures');
  await expect(help.getByRole('heading', { name: 'Follow both signatures' })).toBeFocused();
  await button(help, 'Open Procedures').press('Enter');
  await expect(help).toBeHidden();
  await action('New procedure').click();
  expect(writes).toEqual([]);

  await area.getByLabel('Procedure ID', { exact: true }).fill(practiceSop.procedure_id);
  await area.getByLabel('Title', { exact: true }).fill(practiceSop.title);
  await area.getByLabel('Station', { exact: true }).fill(practiceSop.station);
  await area.getByLabel('Tags (optional)').fill('Calibration');
  const step = area.getByRole('region', { name: 'Step 1', exact: true });
  await step.getByLabel('Step title').fill(practiceSop.step.title);
  await step.getByLabel('Warning (optional)').fill(practiceSop.step.warning);
  await step.getByLabel('Instruction', { exact: true }).fill(practiceSop.step.instruction);
  await step.getByLabel('Expected result').fill(practiceSop.step.expected);
  await attachPracticeDiagram(step.getByLabel('Photo', { exact: true }));
  await step.getByLabel('Image description').fill(practiceSop.alt);
  await step.getByLabel('Required check').selectOption('pass');
  await area.getByLabel('What changed?').fill(practiceSop.revision_note);
  await area.getByLabel('Required supervisor reviews').selectOption('2');
  await area.getByLabel('Choose who must sign').check();
  await area.getByLabel('Reviewer 1').selectOption(first.sid);
  await area.getByLabel('Reviewer 2').selectOption(second.sid);
  await area.getByLabel('Review in order').check();
  await area.getByLabel('Share a draft').check();
  await area.getByRole('combobox', { name: 'Colleague 1', exact: true }).selectOption(second.sid);
  await area.getByLabel('Handover note').fill(handover);
  await action('Save draft').click();
  await expect(exact('Draft revision 1 saved. Review before approval.')).toBeVisible();
  expect(saves).toHaveLength(1);
  expect(saves[0]).toMatchObject({
    expected_context: { actor_sid: author.sid },
    content: { procedure_id: practiceSop.procedure_id, signoffs: 2 },
    approvers: [first.sid, second.sid],
    handoff: { contributors: [second.sid], ordered: true, note: handover },
  });
  expect(saves[0].content).not.toHaveProperty('handoff');

  await visit('second');
  await area
    .getByRole('combobox', { name: 'Show', exact: true })
    .selectOption({ label: 'Shared with me' });
  await action(practiceSop.title).click();
  await expect(exact('Shared with you')).toBeVisible();
  await expect(exact(handover)).toBeVisible();
  await expect(exact('Waiting for Jordan Lane to review this revision.')).toBeVisible();
  for (const label of ['Sign first review', 'Approve revision', 'Return for changes'])
    await expect(action(label)).toHaveCount(0);
  expect(reviews).toHaveLength(0);

  const notes = ['Verified the warning and photo.', 'Checked both marks and the pass criterion.'];
  for (const who of ['first', 'second'] as const) {
    const index = who === 'first' ? 0 : 1;
    await visit(who);
    await action('Approvals').click();
    await action(practiceSop.title).click();
    await expect(area.getByText(/^Private .* revision\./)).toContainText(index + ' of 2');
    if (index === 1) await expect(exact(notes[0])).toBeVisible();
    const sign = action(index === 0 ? 'Sign first review' : 'Approve revision');
    await area.getByLabel('Review note', { exact: true }).fill(notes[index]);
    await expect(sign).toBeDisabled();
    await area
      .getByRole('checkbox', { name: /I reviewed the English instruction for revision 1/ })
      .check();
    await sign.click();
    await expect(
      exact(
        index === 0
          ? 'Review saved. A second supervisor must sign.'
          : 'Approved revision 1 is now current.',
      ),
    ).toBeVisible();
    expect(reviews).toHaveLength(index + 1);
    expect(reviews[index]).toMatchObject({
      expected_context: { actor_sid: actors[who].sid },
      procedure_id: practiceSop.procedure_id,
      revision: '1',
      decision: 'approve',
      reviewed_languages: ['en'],
      note: notes[index],
    });
    if (index === 0) {
      await expect(exact('INS-25 · Revision 1 · reviewing')).toBeVisible();
      await expect(action('Approve revision')).toHaveCount(0);
    }
  }
  await expect(exact('INS-25 · Revision 1 · approved')).toBeVisible();
  await expect(area.getByRole('heading', { name: 'Record work · Revision 1' })).toBeVisible();
  expect(writes).toEqual([
    '/lean/save-procedure',
    '/lean/review-procedure',
    '/lean/review-procedure',
  ]);
});
