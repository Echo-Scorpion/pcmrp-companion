import { expect, test, type Locator, type Page } from '@playwright/test';
import type { SaveProcedure, SopUpload } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

declare global {
  interface Window {
    __captureFixture: {
      tracks: MediaStreamTrack[];
      localLanguages: string[];
      speech: 'idle' | 'listening' | 'stopped' | 'cancelled';
      available: boolean;
    };
  }
}

async function editor(page: Page) {
  await pilotFor(page, ['procedures']);
  await page.addInitScript(() => {
    // Replace both APIs before launch. No physical input device is used.
    const state: Window['__captureFixture'] = {
      tracks: [],
      localLanguages: [],
      speech: 'idle',
      available: true,
    };
    class LocalSpeech {
      static async available(options: { processLocally: boolean; langs: string[] }) {
        if (!options.processLocally) throw Error('Local speech only');
        return state.available ? 'available' : 'unavailable';
      }
      lang = '';
      processLocally = false;
      onstart?: () => void;
      onresult?: (event: object) => void;
      onend?: () => void;
      start() {
        if (!this.processLocally) throw Error('Local speech only');
        state.localLanguages.push(this.lang);
        state.speech = 'listening';
        this.onstart?.();
      }
      stop() {
        state.speech = 'stopped';
        const transcript = this.lang.startsWith('es') ? 'Mida 12 mm.' : 'Measure 12 mm.';
        this.onresult?.({ results: [{ isFinal: true, 0: { transcript } }] });
        this.onend?.();
      }
      abort() {
        state.speech = 'cancelled';
      }
    }
    Object.defineProperty(window, 'SpeechRecognition', { value: LocalSpeech });
    Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined });
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        async getUserMedia(options: MediaStreamConstraints) {
          if (options.audio !== false || !options.video) throw Error('Fixture camera only');
          const canvas = document.createElement('canvas');
          canvas.width = 320;
          canvas.height = 180;
          const brush = canvas.getContext('2d')!;
          const stream = canvas.captureStream(15);
          const [track] = stream.getVideoTracks();
          state.tracks.push(track);
          let x = 0;
          const timer = setInterval(() => {
            if (track.readyState === 'ended') return clearInterval(timer);
            brush.fillStyle = '#2366aa';
            brush.fillRect(0, 0, 320, 180);
            brush.fillStyle = '#fff';
            brush.fillRect(x++ % 310, 50, 10, 60);
          }, 45);
          return stream;
        },
      },
    });
    window.__captureFixture = state;
  });
  const base = leanGuideHandler();
  const writes: { uploads: SopUpload[]; saved?: SaveProcedure } = { uploads: [] };
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    if (command && path === '/lean/sop-upload') {
      const upload: SopUpload = JSON.parse(raw);
      writes.uploads.push(upload);
      return {
        status: 200,
        data: {
          contract: 'companion-v1',
          context: upload.expected_context,
          outcome: 'saved',
          revision: String(upload.part + 1),
          reference: upload.sha256,
        },
      };
    }
    if (command && path === '/lean/save-procedure') {
      writes.saved = JSON.parse(raw);
      // Leave the draft in the editor. The service tests cover actual persistence.
      return { status: 409, data: { error: 'stale_lean' } };
    }
    return base(path, raw, command);
  });
  await home(page);
  expect(await page.evaluate(() => window.__captureFixture.tracks.length)).toBe(0);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area').first();
  await button(area, 'New procedure').click();
  return {
    area,
    step: area.getByRole('region', { name: 'Step 1', exact: true }),
    writes,
    dialog: page.getByRole('dialog'),
    choice: area.getByRole('combobox', { name: 'Catalog picture' }),
  };
}

async function pictures(input: Locator, names: string[]) {
  await input.evaluate(async (element, files) => {
    const picker = element as HTMLInputElement;
    const transfer = new DataTransfer();
    for (const name of files) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 120;
      const context = canvas.getContext('2d')!;
      context.fillStyle = name;
      context.fillRect(0, 0, 120, 120);
      const blob = await new Promise<Blob>((resolve) =>
        canvas.toBlob((result) => resolve(result!), 'image/png'),
      );
      transfer.items.add(new File([blob], name + '.png', { type: 'image/png' }));
    }
    picker.files = transfer.files;
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  }, names);
}

test('Capture · release the camera, inspect the picture and transfer only on Save @unattended', async ({
  page,
}) => {
  const { area, dialog, step, choice, writes } = await editor(page);
  await area.getByLabel('Procedure ID', { exact: true }).fill('CAM-1');
  await area.getByLabel('Title', { exact: true }).fill('Check clearance');
  await area.getByLabel('Station', { exact: true }).fill('Bench 1');
  await step.getByLabel('Step title').fill('Align the clip');
  await step.getByLabel('Instruction', { exact: true }).fill('Place the clip on the mark.');
  await step.getByLabel('Expected result', { exact: true }).fill('The mark is visible.');
  await area.getByLabel('What changed?').fill('Show the mark.');
  await button(step, 'Edit photo or video').click();
  await button(dialog, 'Take a photo').click();
  await button(dialog, 'Capture photo').click();
  await expect(button(dialog, 'Attach image')).toBeVisible();
  expect(await page.evaluate(() => window.__captureFixture.tracks[0].readyState)).toBe('ended');
  await button(dialog, 'Attach image').click();
  await step.getByLabel('Photo description 1').fill('White line');
  await expect(choice.locator('option:checked')).toContainText('Automatic · Step 1');
  await choice.selectOption({ index: 1 });
  const key = await choice.inputValue();
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  await button(area, 'Preview picture').click();
  await expect(area.locator('.studio-cover-preview img')).toHaveAttribute('alt', 'White line');
  expect(writes.uploads).toEqual([]);
  await button(area, 'Save draft').click();
  await expect.poll(() => writes.saved?.content.thumbnail_sha256).toBe(key);
  expect(writes.uploads).toMatchObject([{ sha256: key, purpose: 'instruction', part: 0 }]);
  expect(writes.saved?.content.steps[0].media).toMatchObject([{ sha256: key, alt: 'White line' }]);
});

test('Capture · one gallery selection per step or all files on the current step @unattended', async ({
  page,
}) => {
  const { area, step, choice, writes } = await editor(page);
  await area.getByText('Create steps from photos or videos', { exact: true }).click();
  await pictures(area.getByLabel('Create steps from files'), ['teal', 'orange']);
  await expect(step.getByLabel('Step title')).toHaveValue('teal');
  await expect(area.getByRole('heading', { name: 'Steps · 2' })).toBeVisible();
  await pictures(step.getByLabel('Add photos or videos'), ['blue', 'pink']);
  await expect(step.getByLabel('Photo description 3')).toHaveValue('pink');
  await choice.selectOption({ label: 'Step 2 · Photo 1 · orange' });
  const selected = await choice.inputValue();
  await button(step, 'Move step 1 down').click();
  await expect(choice.locator('option:checked')).toHaveText('Step 1 · Photo 1 · orange');
  await expect(choice).toHaveValue(selected);
  await area
    .getByRole('navigation', { name: 'Step order' })
    .getByRole('button', { name: /orange/ })
    .click();
  await step.getByLabel('Example label').selectOption('bad');
  await expect(choice.locator('option:checked')).toHaveText('Automatic · Step 2 · Photo 1 · teal');
  expect(writes.uploads).toEqual([]);
});

test('Capture · reuse the camera for a short video timeline and discard a second preview @unattended', async ({
  page,
}) => {
  const { area, step, dialog, writes } = await editor(page);
  await button(area, 'Steps from video').click();
  await button(dialog, 'Record camera').click();
  await expect(dialog.getByText(/^[1-9]\d* \/ 59 seconds$/)).toBeVisible();
  await button(dialog, 'Stop recording').click();
  await expect(dialog.getByLabel('Frame seconds')).toBeVisible();
  await button(dialog, 'Cancel').click();
  await button(step, 'Edit photo or video').click();
  await button(dialog, 'Take a photo').click();
  await expect(button(dialog, 'Capture photo')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => window.__captureFixture.tracks.map((t) => t.readyState)))
    .toEqual(['ended', 'ended']);
  expect(writes.uploads).toEqual([]);
});

test('Capture · review local speech before editing the source or translation @unattended', async ({
  page,
}) => {
  const { area, step, dialog, writes } = await editor(page);
  const instruction = step.getByLabel('Instruction', { exact: true });
  await instruction.fill('Start here.');
  await instruction.press('Control+a');
  await instruction.press('Control+b');
  const warning = step.locator('.sop-text-preview strong');
  await expect(warning).toHaveText('Start here.');
  await button(step, 'Dictate instruction').click();
  await button(dialog, 'Start microphone').click();
  await button(dialog, 'Stop dictation').click();
  await expect(dialog.getByLabel('Words to add')).toHaveValue('Measure 12 mm.');
  await expect(instruction).toHaveValue('Start here.');
  await button(dialog, 'Add to instruction').click();
  await expect(instruction).toHaveValue('Start here. Measure 12 mm.');
  await expect(warning).toHaveText('Start here.');
  await button(area, 'Add language').click();
  const language = area.getByRole('combobox', { name: 'Translation language', exact: true });
  await language.fill('Espanol');
  await language.press('Enter');
  await button(area, 'Dictate instruction · Step 1').click();
  await button(dialog, 'Start microphone').click();
  await button(dialog, 'Stop dictation').click();
  await button(dialog, 'Add to instruction').click();
  await expect(area.getByRole('textbox', { name: 'Instruction', exact: true })).toHaveValue(
    'Mida 12 mm.',
  );
  await page.evaluate(() => {
    window.__captureFixture.available = false;
  });
  await button(area, 'Dictate instruction · Step 1').click();
  await button(dialog, 'Start microphone').click();
  await expect(dialog.getByRole('alert')).toContainText('On-device dictation is unavailable');
  await button(dialog, 'Focus for voice access').click();
  await expect(dialog.getByLabel('Words to add')).toBeFocused();
  await button(dialog, 'Cancel').click();
  expect(await page.evaluate(() => window.__captureFixture.localLanguages)).toEqual([
    expect.stringMatching(/^en/),
    expect.stringMatching(/^es/),
  ]);
  expect(writes.uploads).toEqual([]);
});
