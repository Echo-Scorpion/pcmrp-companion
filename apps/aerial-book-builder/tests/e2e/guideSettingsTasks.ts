import { expect } from '@playwright/test';
import type {
  ReviewSuggestionBody,
  ServiceUser,
  SuggestionReview,
} from '../../src/service/generated/types.gen';
import type { settingsTasksCaptions } from '../../src/service/guides/settingsTasks';
import { printQueue } from '../../src/service/reportPrintTestFixtures';
import { button, type GuideStories, home, nav } from './guideMovie';
import { demoQuote } from './purchaseOrderCases';
import { mockQuoteService } from './supplierQuoteCases';

// Supplement the inventory fixture with a receiver whose access already exists.
function receiverFixture() {
  const receiver: ServiceUser = {
    account_name: 'SHOP\\Receiver',
    sid: 'S-1-5-21-1-2-3-2009',
    enabled: true,
    role: 'Operator',
    revision: '1',
    permissions: {
      assign_part_types: false,
      manage_part_types: false,
      manage_users: false,
      submit_suggestions: false,
      purchasing: true,
      prepare_purchases: false,
      approve_purchases: false,
      receive_purchases: true,
    },
  };
  window.__personalReply = ({ path }) => {
    if (path === '/users/access')
      return {
        data: {
          role: 'Administrator',
          permissions: {
            assign_part_types: true,
            manage_part_types: true,
            manage_users: true,
            submit_suggestions: true,
            purchasing: true,
            prepare_purchases: true,
            approve_purchases: true,
            receive_purchases: true,
          },
          supports_purchase_limits: true,
        },
      };
    if (path === '/users/list') return { data: { users: [receiver] } };
  };
}

// The reviewer is also the sender of #27. The sender view receives only that report's
// public history, never the linked report, administrator note or another user's reply.
function suggestionFixture() {
  window.__personalSettings = { default_menu: null, menu_revision: null };
  const received: SuggestionReview = {
    state: 'received',
    revision: null,
    updated_at: null,
    linked_to: null,
    linked_count: 0,
    internal_note: null,
    reply: null,
  };
  const earlier = {
    suggestion_id: '12',
    submitted_at: '2026-12-04T15:00:00Z',
    submitted_by: 'SHOP\\Operator',
    message: 'The last heading in the supplier comparison gets cut off in a narrow window.',
    review: {
      ...received,
      state: 'reviewing',
      revision: '1',
      updated_at: '2026-12-04T16:00:00Z',
    },
  };
  const mine = { suggestion_id: '27', submitted_at: '2026-12-07T16:45:00Z', message: '' };
  let review = received;
  window.__personalReply = ({ path, body }) => {
    if (path === '/suggestions/submit') {
      mine.message = JSON.parse(body).message;
      return { data: { suggestion_id: mine.suggestion_id } };
    }
    if (path === '/suggestions/list')
      return {
        data: {
          suggestions: [{ ...mine, submitted_by: 'SHOP\\Current', review }, earlier],
          next_before_id: null,
        },
      };
    if (path === '/suggestions/review') {
      const change: ReviewSuggestionBody = JSON.parse(body);
      if (
        change.suggestion_id !== mine.suggestion_id ||
        change.state !== 'linked' ||
        change.linked_to !== earlier.suggestion_id ||
        change.expected_revision !== review.revision
      )
        throw new Error('Expected a review of the matching suggestion.');
      earlier.review.linked_count = 1;
      review = {
        ...received,
        state: 'reviewing',
        revision: '1',
        linked_to: change.linked_to,
        updated_at: '2026-12-07T16:50:00Z',
        internal_note: change.internal_note ?? null,
        reply: change.reply ?? null,
      };
      return { data: { revision: review.revision } };
    }
    if (path === '/suggestions/mine') {
      const { state, updated_at, reply } = review;
      const history = updated_at ? [{ state, updated_at, reply }] : [];
      return { data: { suggestions: [{ ...mine, history }], next_before_id: null } };
    }
  };
}

export const settingsTasksStories: GuideStories<typeof settingsTasksCaptions> = {
  async 'settings-task-workstation'(film, page) {
    await page.addInitScript(() => {
      let signedIn = true;
      window.__employeeAccountFixture = ({ action }) => {
        if (action === 'sign-out') {
          signedIn = false;
          window.__inventoryScenario.forbidden = true;
        }
        return { status: signedIn ? 'employee' : 'signed_out' };
      };
      window.__personalSettings = { default_menu: null, menu_revision: null };
      window.__personalReply = ({ path, body }) => {
        if (path !== '/users/navigation') return;
        const { layout, expected_revision } = JSON.parse(body);
        if (layout !== 'top' || expected_revision !== null)
          throw new Error('Expected the first menu default.');
        window.__personalSettings = { default_menu: layout, menu_revision: '1' };
        return { data: { revision: '1' } };
      };
    });
    await home(page);
    // Save a known working Book setup through Settings before the simulated printer change.
    await nav(page, 'Settings').click();
    await button(page, 'Printing').click();
    const books = page.getByRole('group', { name: 'Books', exact: true });
    const finishing = books.getByLabel('Book default finishing');
    const saved = page.getByText('Print preferences saved on this workstation.');
    const reportCopies = page.getByLabel('Report default copies');
    await books.getByLabel('Book preferred printer').selectOption(printQueue);
    await books.getByLabel('Book paper to check').selectOption('Letter');
    await finishing.selectOption('StapleTopLeft');
    await reportCopies.fill('2');
    await expect(books).toContainText('Stapling reported');
    await button(page, 'Save print preferences').click();
    await expect(saved).toBeVisible();
    await page.reload();
    await page.evaluate(() => {
      window.__printerFeatures = 'no-staple';
    });
    await expect(page.getByRole('status')).toHaveText('Connected');

    await film.click(nav(page, 'Settings'));
    await film.click(button(page, 'Navigation'));
    await film.click(page.getByRole('checkbox', { name: 'Use Top Menus' }));
    await film.click(button(page, 'Save as my default'));
    await film.show(page.getByText('Saved default · Top menus', { exact: true }));

    await film.click(button(page, 'Printing'));
    await expect(finishing).toHaveValue('StapleTopLeft');
    await expect(books.getByRole('alert')).toContainText('stapling');
    await film.show(books);
    await film.show(books.getByRole('alert'));
    await finishing.selectOption('');
    await expect(button(page, 'Save print preferences')).toBeEnabled();
    await film.show(finishing);

    await film.click(button(page, 'My account'));
    const summary = page.getByRole('region', { name: 'This session' });
    await expect(summary).toContainText('Unsaved here · 1');
    await expect(summary).toContainText('Shared submissions · 1');
    await film.show(summary);
    await film.click(button(summary, 'Return to printing'));
    await expect(finishing).toHaveValue('');
    await expect(books.getByLabel('Book paper to check')).toHaveValue('Letter');
    await film.click(button(page, 'Save print preferences'));
    await expect(reportCopies).toHaveValue('2');
    await film.show(saved);
    await film.click(button(page, 'My account'));
    await expect(summary).toContainText('No tracked drafts or requests awaiting confirmation.');
    const account = page.getByRole('dialog', { name: 'Change your password' });
    await film.click(button(account, 'Sign out'));
    const next = page.getByRole('dialog', { name: 'Sign in to Companion' });
    await film.show(next.getByRole('heading', { name: 'Sign in to Companion' }));
    await expect(next).not.toContainText('Shared submissions');
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.some(({ method }) => method.endsWith('.print.submit')),
      ),
    ).toBe(false);
  },

  async 'settings-task-part-preview'(film, page) {
    await page.addInitScript(() => {
      window.__quoteDestination = true;
    });
    await home(page);
    await film.click(nav(page, 'Settings'));
    await film.click(button(page, 'Add part type'));
    await film.fill(page.getByLabel('Part Type name', { exact: true }), 'Machined bracket');
    const source = page.getByLabel('Make or buy');
    await source.selectOption('make');
    await film.show(source);
    await film.click(page.getByLabel('Creates work orders'));
    await film.click(page.getByText('Try this rule on a sample part', { exact: true }));

    const preview = page.getByRole('region', { name: 'Part type preview' });
    const structure = preview.getByLabel('Sample structure');
    const permission = preview.getByLabel('Preview permissions');
    const destination = page.getByLabel('Shortages action destination');
    await film.fill(preview.getByLabel('Sample part number'), 'TEST-001');
    await structure.selectOption('part-bom');
    await film.show(structure);
    await film.show(preview.getByText(/Eligible for a Book work order/));
    await film.show(preview.getByText('Shown in production orders', { exact: true }));
    await expect(preview.getByRole('alert')).toContainText('assemblies only');
    await film.show(preview.getByRole('alert'));
    await structure.selectOption('assembly');
    await expect(preview.getByRole('alert')).toHaveCount(0);
    await film.show(preview.getByText('Open Work Orders', { exact: true }));

    await destination.selectOption('quotes');
    await film.show(destination);
    await expect(preview.getByRole('alert')).toContainText('Purchasing access');
    await film.show(preview.getByRole('alert'));
    await permission.selectOption('buyer');
    await film.show(permission);
    await film.show(preview.getByText('Prepare a supplier quote', { exact: true }));
    await film.click(button(page, 'Cancel'));
    await expect(button(page, 'Add part type')).toBeVisible();
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.some(({ params }) => !!params.commandId),
      ),
    ).toBe(false);
  },

  async 'settings-task-access'(film, page) {
    await page.addInitScript(receiverFixture);
    await home(page);
    await film.click(nav(page, 'Settings'));
    await film.click(button(page, 'Users'));
    const edit = button(page, 'Edit access for SHOP\\Receiver');
    await film.click(edit);

    const table = page.getByRole('table', { name: 'Effective access' });
    const receiving = table.getByRole('row').filter({ hasText: 'Receive and inspect' });
    const approval = table.getByRole('row').filter({ hasText: 'Approve and issue' });
    const visibilityRow = table.getByRole('row').filter({ hasText: 'View supplier prices' });
    const preparation = table.getByRole('row').filter({ hasText: 'Prepare quotes' });
    const visibility = page.getByRole('checkbox', {
      name: 'View supplier prices, quotes and purchase orders',
    });
    const grant = page.getByRole('checkbox', { name: 'Receive and inspect purchase orders' });
    await expect(receiving.getByRole('cell')).toHaveText(['Allowed', 'Allowed', 'Unchanged']);
    await film.show(receiving);
    await film.click(visibility);
    await expect(grant).toBeDisabled();
    await film.show(page.getByText(/Removing purchasing visibility/));
    await expect(receiving.getByRole('cell')).toHaveText(['Allowed', 'No access', 'Lost']);
    await film.show(receiving);
    await film.click(visibility);
    await expect(grant).not.toBeChecked();
    await film.click(grant);
    await expect(visibilityRow.getByRole('cell')).toHaveText(['Allowed', 'Allowed', 'Unchanged']);
    await expect(preparation.getByRole('cell')).toHaveText(['No access', 'No access', 'Unchanged']);
    await film.show(preparation);
    await expect(receiving.getByRole('cell')).toHaveText(['Allowed', 'Allowed', 'Unchanged']);
    await film.show(receiving);
    await expect(approval.getByRole('cell')).toHaveText(['No access', 'No access', 'Unchanged']);
    await film.show(approval);
    await film.click(button(page, 'Cancel'));
    await expect(edit).toBeVisible();
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.some(({ params }) => params.path === '/users/save'),
      ),
    ).toBe(false);
  },

  async 'settings-task-suggestion-reply'(film, page) {
    await page.addInitScript(suggestionFixture);
    await mockQuoteService(page, { initial: demoQuote });
    await home(page);
    await nav(page, 'Supplier Quotes').click();
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await film.show(page.getByRole('table', { name: 'Supplier replies for COMP' }));
    const open = button(page, 'Suggest an improvement');
    const dialog = page.getByRole('dialog', { name: 'Suggest an improvement' });
    const include = dialog.getByLabel('Include screen details');
    const message = 'Please wrap the last comparison heading so I can read it in a narrow window.';
    const note = 'Check the headings at the smallest supported width.';
    const reply = 'Thanks for the example. We are checking how the headings fit in narrow windows.';

    await film.click(open);
    await film.fill(dialog.getByLabel('What would you like to improve?'), message);
    await expect(include).not.toBeChecked();
    await film.click(include);
    await film.click(dialog.getByLabel('This concerns the comparison'));
    const context = dialog.getByText(/Included above your message/);
    await expect(context).toContainText('Supplier Quotes, comparison · Companion');
    await film.show(context);
    await film.click(button(dialog, 'Send suggestion'));
    await expect(page.getByText('Suggestion sent.')).toBeVisible();

    await film.click(nav(page, 'Settings'));
    await film.click(button(page, 'Suggestions'));
    const inbox = page.getByRole('list', { name: 'Employee suggestions' });
    const original = 'The last heading in the supplier comparison gets cut off in a narrow window.';
    await expect(inbox).toContainText(original);
    await expect(inbox).toContainText(message);
    await film.click(button(inbox, 'Review suggestion #27'));
    const status = inbox.getByLabel('Review status');
    await status.selectOption('linked');
    await film.show(status);
    await film.fill(inbox.getByLabel('Follow suggestion number'), '12');
    await film.fill(inbox.getByLabel('Private administrator note'), note);
    await film.fill(inbox.getByLabel('Reply to this sender'), reply);
    await film.click(button(inbox, 'Save review'));
    await film.show(inbox.getByText('Reviewing · Follows #12', { exact: true }));

    await film.click(open);
    await film.click(button(dialog, 'My suggestions'));
    const mine = dialog.getByRole('region', { name: 'My suggestions' });
    await expect(mine).toContainText('#27 · Reviewing');
    await expect(mine).toContainText(message);
    await expect(mine).toContainText('Supplier Quotes, comparison · Companion');
    await expect(mine).not.toContainText('North Supply');
    await expect(mine).not.toContainText('RFQ 103');
    await expect(mine).not.toContainText(note);
    await expect(mine).not.toContainText(original);
    await expect(mine).not.toContainText('#12');
    await film.show(mine.getByText(reply, { exact: true }));
  },
};
