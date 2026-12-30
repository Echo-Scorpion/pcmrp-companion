import { expect, test, type Page } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
async function settings(page: Page) {
  await page.addInitScript(() => {
    let revision = 1;
    let name: string | null = null;
    let picture: string | null = null;
    let first: { id: string; body: string } | undefined;
    window.__employeeAccountFixture = () => ({ status: 'windows' });
    window.__personalReply = (params) => {
      if (params.path === '/profile/status') {
        const { include_personal } = JSON.parse(params.body);
        return {
          data: {
            account_kind: 'windows',
            revision: '21',
            contact: null,
            pending_contact: null,
            can_invite: false,
            can_remove: false,
            mail_ready: false,
            removal_reason: 'mail_unavailable',
            ...(include_personal
              ? { personal: { revision: String(revision), display_name: name, picture } }
              : {}),
          },
        };
      }
      if (params.path !== '/profile/change') return;
      const body = JSON.parse(params.body);
      const saved = { data: { status: 'saved', challenge_id: null } };
      if (first && first.id === params.commandId && first.body === params.body) return saved;
      if (
        !params.commandId ||
        body.action !== 'set_personal' ||
        body.expected_revision !== String(revision) ||
        Object.keys(body).length !== 4 ||
        !body.expected_context?.actor_sid ||
        !body.personal
      )
        return { status: 409, data: { status: 'stale_profile', challenge_id: null } };
      const p = body.personal;
      if (p.picture_action === 'replace') {
        if (!/^[a-zA-Z0-9+/]{65536}$/.test(p.picture))
          return { status: 422, data: { error: 'image' } };
        picture = p.picture;
      } else if (p.picture_action === 'remove') picture = null;
      name = p.display_name;
      revision++;
      if (!first) {
        first = { id: params.commandId, body: params.body };
        // The server saved the picture. The first receipt is incomplete.
        return { data: { status: 'saved' } };
      }
      return saved;
    };
  });
  await page.goto('/');
  await openServiceWorkflow(page, 'Settings');
  await button(page, 'Navigation').click();
  await button(page, 'Edit my name and photo').click();
}

async function picture(page: Page, kind: 'png' | 'jpeg') {
  const sample = await page.evaluate((format) => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = format === 'png' ? '#225ac5' : '#e05f1a';
    ctx.fillRect(0, 0, 160, 128);
    return canvas.toDataURL('image/' + format).split(',')[1];
  }, kind);
  return {
    name: 'local-private.' + kind,
    mimeType: 'image/' + kind,
    buffer: Buffer.from(sample, 'base64'),
  };
}

test('Account profile · choose replace remove and retry a private photo without changing sign-in @unattended', async ({
  page,
}) => {
  await settings(page);
  const field = page.getByRole('textbox', { name: 'Display name' });
  const photo = page.getByRole('img', { name: 'Profile photo' });
  const input = page.locator('input[type=file][aria-label="Profile photo"]');
  const save = button(page, 'Save profile');
  const success = page.getByText('Profile saved.', { exact: true });
  const rgb = async () =>
    photo.evaluate((canvas) =>
      Array.from((canvas as HTMLCanvasElement).getContext('2d')!.getImageData(64, 64, 1, 1).data),
    );
  await field.fill('Emily Chen');
  await input.setInputFiles(await picture(page, 'png'));
  await expect(photo).toBeVisible();
  expect(await rgb()).toEqual([34, 90, 197, 255]);
  await input.setInputFiles({
    name: 'broken.png',
    mimeType: 'image/png',
    buffer: Buffer.from('unreadable'),
  });
  await expect(page.getByRole('alert')).toContainText('25 megapixels');
  expect(await rgb()).toEqual([34, 90, 197, 255]);
  await save.click();
  await expect(page.getByText('We could not confirm the save.', { exact: false })).toBeVisible();
  await expect(field).toBeDisabled();
  await button(page, 'Retry original request').click();
  await expect(success).toBeVisible();
  await button(page, 'Close profile').click();
  await button(page, 'Edit my name and photo').click();
  await expect(field).toHaveValue('Emily Chen');
  expect(await rgb()).toEqual([34, 90, 197, 255]);
  await input.setInputFiles(await picture(page, 'jpeg'));
  await expect(button(page, 'Undo')).toBeVisible();
  const orange = await rgb();
  expect(orange[0]).toBeGreaterThan(200);
  await save.click();
  await expect(success).toBeVisible();
  expect(await rgb()).toEqual(orange);
  await button(page, 'Remove photo').click();
  await expect(photo).toHaveCount(0);
  await button(page, 'Undo').click();
  expect(await rgb()).toEqual(orange);
  await button(page, 'Remove photo').click();
  await field.fill('');
  await save.click();
  await expect(success).toBeVisible();
  await button(page, 'Close profile').click();
  await button(page, 'Edit my name and photo').click();
  await expect(field).toHaveValue('');
  await expect(photo).toHaveCount(0);
  const writes = await page.evaluate(() =>
    window.__inventoryRequests
      .filter(({ params }) => params.commandId)
      .map(({ params }) => [
        params.path,
        params.commandId,
        JSON.parse(params.body).personal.picture_action,
        params.body.includes('local-private'),
      ]),
  );
  expect(writes[0]).toEqual(writes[1]);
  expect(writes.map(([path, , action, filename]) => [path, action, filename])).toEqual(
    ['replace', 'replace', 'replace', 'remove'].map((a) => ['/profile/change', a, false]),
  );
});
