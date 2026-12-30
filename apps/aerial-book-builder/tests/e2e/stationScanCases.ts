import { expect, test, type Page } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { capturePracticeLabels, leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import { taskFixture } from './taskGuideFixture';

// Rows from the ReportLab QRCode encoder, error correction M, stored as bits.
// TR/A1234567ABCD
const training = [
  0x1fca7f, 0x104b41, 0x174b5d, 0x174e5d, 0x174d5d, 0x105b41, 0x1fd57f, 0xb00, 0x12dca0, 0x2b8f6,
  0x1275c9, 0x159a90, 0xe5d39, 0x16aa, 0x1fcceb, 0x105b69, 0x174a95, 0x175407, 0x174d79, 0x1046f5,
  0x1fdbbc,
];
// TASK/T0123456789ABCDEF/2027-03-12
const datedTask = [
  0x1fcf57f, 0x105e241, 0x174d55d, 0x174a05d, 0x1750d5d, 0x1048c41, 0x1fd557f, 0x4300, 0x1546612,
  0x68d90a, 0x19d54dd, 0xdaaa87, 0x1c53500, 0x59f06d, 0x1163b29, 0xba548b, 0x167a5f5, 0x16518,
  0x1fc4d56, 0x104ad1a, 0x17555f5, 0x1747acc, 0x175b3d5, 0x104d843, 0x1fd766d,
];
// https://example.invalid/
const external = [
  0x1fd147f, 0x1042d41, 0x1755f5d, 0x174fe5d, 0x174e85d, 0x105ac41, 0x1fd557f, 0xf300, 0x146a125,
  0x1a932eb, 0x19e4e9d, 0x34528, 0x1a78361, 0xe90b63, 0x1a6ebcd, 0x3841b8, 0x18ff1f2, 0x1d911,
  0x1fd1d51, 0x104f710, 0x17453f2, 0x1744096, 0x175abbb, 0x10473f0, 0x1fd5549,
];
function grid(rows: number[]) {
  return rows.map((row) => row.toString(2).padStart(rows.length, '0'));
}

declare global {
  interface Window {
    __stationFixture: {
      photo: (grid: string[]) => string;
      calls: number;
      tracks: MediaStreamTrack[];
      permit?: () => void;
    };
  }
}

async function visit(page: Page, area: 'Procedures' | 'Kanban' | 'Skills') {
  const fixture = taskFixture();
  const { data } = leanGuideHandler()('/lean/cards', JSON.stringify({ expected_context: {} }));
  const card = (data as { items: { grid: string[] }[] }).items[0].grid;
  await pilotFor(page, ['kanban', 'procedures', 'skills']);
  await capturePracticeLabels(page);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    if (path === '/lean/skills-mine')
      return {
        status: 200,
        data: {
          context: JSON.parse(raw).expected_context,
          contract: 'companion-v1',
          today: '2027-03-12',
          linked: true,
          targets: [],
          assignments: [],
        },
      };
    return fixture.handle(path, raw, command);
  });
  await page.addInitScript((label) => {
    function draw(rows: string[]) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = (rows.length + 8) * 8;
      const pen = canvas.getContext('2d')!;
      pen.fillStyle = 'white';
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.fillStyle = 'black';
      rows.forEach((row, y) =>
        Array.from(row).forEach((bit, x) => {
          if (bit === '1') pen.fillRect((x + 4) * 8, (y + 4) * 8, 8, 8);
        }),
      );
      return canvas;
    }
    window.__stationFixture = {
      photo: (rows) => draw(rows).toDataURL('image/png').split(',')[1],
      calls: 0,
      tracks: [],
    };
    // No physical media devices, permission grants or remote decoders.
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        async getUserMedia() {
          const mock = window.__stationFixture;
          mock.calls++;
          if (mock.calls === 1) throw new DOMException('Blocked', 'NotAllowedError');
          if (mock.calls === 2)
            await new Promise<void>((resolve) => {
              mock.permit = resolve;
            });
          const canvas = draw(label);
          const stream = canvas.captureStream(5);
          const [track] = stream.getVideoTracks();
          mock.tracks.push(track);
          const tick = setInterval(() => {
            if (track.readyState === 'ended') return clearInterval(tick);
            canvas.getContext('2d')!.drawImage(canvas, 0, 0);
          }, 125);
          return stream;
        },
      },
    });
  }, card);
  await home(page);
  await nav(page, area).click();
  return fixture;
}

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Scan code' });
async function photo(page: Page, rows: string[]) {
  const data = await page.evaluate((rows) => window.__stationFixture.photo(rows), rows);
  const choosing = page.waitForEvent('filechooser');
  await button(dialog(page), 'Choose photo').click();
  await (
    await choosing
  ).setFiles({ name: 'label.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
}

test('Station scan · check and confirm a procedure photo before a separate lookup @unattended', async ({
  page,
}) => {
  const fixture = await visit(page, 'Procedures');
  const { data } = leanGuideHandler()(
    '/lean/procedure',
    JSON.stringify({ expected_context: {}, procedure_id: 'INS-10' }),
  );
  const rows = (data as { grid: string[] }).grid;
  const area = page.locator('.lean-area');
  const field = area.getByLabel('Scan station code or enter procedure ID');
  const trigger = button(area, 'Scan code');
  await field.fill('KEEP');
  await trigger.press('Enter');
  await expect(button(dialog(page), 'Choose photo')).toBeFocused();
  await photo(page, grid(external));
  await expect(dialog(page).getByRole('alert')).toContainText('does not match');
  await expect(dialog(page)).not.toContainText('https:');
  await photo(page, rows);
  await expect(dialog(page).getByRole('heading', { name: 'SOP/INS-10' })).toBeFocused();
  await expect(field).toHaveValue('KEEP');
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(field).toHaveValue('KEEP');

  // A small workstation still needs a separate, visible confirmation step.
  await page.setViewportSize({ width: 800, height: 640 });
  await trigger.press('Enter');
  await photo(page, rows);
  const review = dialog(page);
  await expect(review.getByRole('heading', { name: 'SOP/INS-10' })).toBeFocused();
  await expect(review).toContainText('Check this code against the printed label.');
  await expect(field).toHaveValue('KEEP');
  expect(await review.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
    1,
  );
  const useCode = button(review, 'Use code');
  await expect(useCode).toBeInViewport({ ratio: 0.95 });
  await expect(button(review, 'Cancel')).toBeInViewport({ ratio: 0.95 });
  await review.screenshot({ path: test.info().outputPath('review-station-code.png') });
  await useCode.press('Enter');
  await expect(field).toHaveValue('SOP/INS-10');
  expect(fixture.requests).not.toContain('/lean/procedure');
  expect(await page.evaluate(() => window.__stationFixture.calls)).toBe(0);
  await field.press('Enter');
  await expect(area.getByLabel('Job', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__leanPrintedSheets)).toEqual([]);
});

test('Station scan · a simulated Kanban camera releases on cancel and after one code @unattended', async ({
  page,
}) => {
  const fixture = await visit(page, 'Kanban');
  const area = page.locator('.lean-area');
  const field = area.getByLabel('Scan code or enter card ID');
  const camera = button(dialog(page), 'Start camera');
  await expect(button(area, 'BIN-24')).toBeVisible();
  const before = [...fixture.requests];
  await button(area, 'Scan code').click();
  await camera.click();
  await expect(dialog(page).getByRole('alert')).toContainText('Camera access was denied');
  await camera.click();
  await expect(dialog(page).getByRole('status')).toBeVisible();
  await button(dialog(page), 'Cancel').click();
  await page.evaluate(() => window.__stationFixture.permit!());
  const tracks = () => page.evaluate(() => window.__stationFixture.tracks.map((t) => t.readyState));
  await expect.poll(tracks).toEqual(['ended']);
  await expect(field).toHaveValue('');
  await button(area, 'Scan code').click();
  await camera.click();
  await expect(dialog(page).getByRole('heading', { name: 'KB/BIN-24/2' })).toBeVisible();
  await expect.poll(tracks).toEqual(['ended', 'ended']);
  await expect(field).toHaveValue('');
  await button(dialog(page), 'Use code').click();
  await expect(field).toHaveValue('KB/BIN-24/2');
  expect(fixture.requests).toEqual(before);
  await button(area, 'Open card').click();
  await expect(button(area, 'Request refill · 40 EA')).toBeVisible();
  expect(fixture.requests).not.toContain('/lean/refill');
  expect(await page.evaluate(() => window.__leanPrintedSheets)).toEqual([]);
});

test('Station scan · dated checks and training slips stay in their own fields @unattended', async ({
  page,
}) => {
  const fixture = await visit(page, 'Procedures');
  const area = page.locator('.lean-area');
  await button(area, 'Track tasks').click();
  await button(area, 'Scan code').click();
  await photo(page, grid(training));
  await expect(dialog(page).getByRole('alert')).toContainText('task card');
  await photo(page, grid(datedTask));
  await button(dialog(page), 'Use code').click();
  await expect(area.getByLabel('Scan a task card or type its ID')).toHaveValue(
    'TASK/T0123456789ABCDEF/2027-03-12',
  );
  expect(fixture.requests).not.toContain('/lean/task-detail');
  await nav(page, 'Skills').click();
  await button(area, 'My training').click();
  await button(area, 'Scan code').click();
  await photo(page, grid(datedTask));
  await expect(dialog(page).getByRole('alert')).toContainText('training slip');
  await photo(page, grid(training));
  await button(dialog(page), 'Use code').click();
  await expect(area.getByLabel('Scan or type a training code')).toHaveValue('TR/A1234567ABCD');
  expect(fixture.requests).not.toContain('/lean/skills-assignment');
  expect(await page.evaluate(() => window.__stationFixture.calls)).toBe(0);
});
