import { expect } from '@playwright/test';
import type { connectorCaptions } from '../../src/service/guides/connectorLessons';
import { exampleCode, registerConnectorFixture } from './connectorFixture';
import { button, home, nav, type GuideStories } from './guideMovie';

export const connectorStories: GuideStories<typeof connectorCaptions> = {
  async 'overview-agent-api'(film, page) {
    await registerConnectorFixture(page, { existingApproval: true });
    await home(page);
    await film.click(nav(page, 'Agent connections'));
    const panel = page.getByRole('region', { name: 'Agent connections', exact: true });
    await film.show(panel.getByRole('group', { name: 'Choose what this agent may read' }));
    const approval = panel.locator('.agent-approval');
    await expect(approval).toContainText('Find inventory');
    await film.show(approval);
    await film.click(button(approval, 'Revoke access for Jordan Lee'));
    await film.click(button(approval, 'Confirm revocation'));
    await expect(panel.getByRole('status')).toHaveText('Access revoked.');
    await film.show(panel.getByText('No active approvals.', { exact: true }));
    await film.show(
      panel.getByRole('row').filter({ hasText: 'Revoke access' }).filter({ hasText: 'Allowed' }),
    );
  },

  async 'use-agent-api'(film, page) {
    await registerConnectorFixture(page);
    await home(page);
    await film.click(nav(page, 'Agent connections'));
    const panel = page.getByRole('region', { name: 'Agent connections', exact: true });
    await film.fill(panel.getByRole('textbox', { name: 'Process code' }), exampleCode);
    await film.click(panel.getByRole('checkbox', { name: /^Find inventory/ }));
    await film.click(button(panel, 'Allow for 10 minutes'));
    const connected = panel.locator('.agent-line').filter({ hasText: 'Connected until' });
    await expect(connected).toContainText('Find inventory');
    await film.show(connected);
    const last = panel.locator('.agent-last');
    await expect(last).toContainText('Last answer · Inventory');
    await expect(last).toContainText('FAB-001');
    await film.show(last);
    await film.click(button(panel, 'Disconnect'));
    await expect(panel.getByRole('status')).toHaveText('Disconnected. Access has ended.');
    await film.show(panel.getByText('No active approvals.', { exact: true }));
    const read = panel
      .getByRole('row')
      .filter({ hasText: 'Find inventory' })
      .filter({ hasText: 'Allowed' });
    await expect(read.locator('code')).toHaveText(/[0-9a-f]{12}/);
    await film.show(read);
    await film.click(button(last, 'Check FAB-001 in Inventory'));
    const details = page.getByRole('complementary', { name: 'Part details' });
    await film.show(details.getByText('Eligible stock', { exact: true }));
  },
};
