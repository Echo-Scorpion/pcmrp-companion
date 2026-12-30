import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import type { PublicGuide, ReadPostWritable } from '../../src/service/generated/types.gen';
import jsQR from 'jsqr';
import { destination } from '../../src/posted/reader';
import { practiceSite } from './skillsPracticeSite';

// Read the displayed pixels at their actual size, including the quiet zone and CSS rounding.
async function readVisitorCode(image: Locator) {
  const png = await image.screenshot();
  const { width, height, pixels } = await image.evaluate(async (_, bytes) => {
    const bitmap = await createImageBitmap(
      new Blob([Uint8Array.from(bytes)], { type: 'image/png' }),
    );
    const { width, height } = bitmap;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return { width, height, pixels: Array.from(ctx.getImageData(0, 0, width, height).data) };
  }, Array.from(png));
  return jsQR(Uint8ClampedArray.from(pixels), width, height)?.data ?? '';
}

export async function verifyVisitorCodes(browser: Browser, panel: Locator) {
  const site = 'https://manuals.example:8443/posted/';
  const token = 'A'.repeat(32);
  // The ordinary desktop QA build has no posted site. The explicit handoff run
  // requires the local build:posted bundle and checks the actual reader through download and loss of access.
  const reader =
    process.env.COMPANION_VISITOR_HANDOFF === '1' ? await practiceSite('posted-web') : null;
  const phone = await browser.newContext({
    serviceWorkers: 'block',
    viewport: { width: 390, height: 844 },
    locale: 'en-US',
  });
  try {
    const rejected: string[] = [];
    const views: unknown[] = [];
    await phone.routeWebSocket('**/*', async (socket) => {
      rejected.push('WebSocket');
      await socket.close();
    });
    await phone.route('**/*', async (route) => {
      const request = route.request();
      const url = request.url();
      if (request.method() === 'GET' && url.startsWith(site)) {
        const part = url.slice(site.length);
        if (!reader && !part)
          return route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><title>Visitor</title>',
          });
        const file = reader?.(part);
        if (file) return route.fulfill(file);
      }
      if (reader && request.method() === 'POST' && url === site + 'api/view') {
        views.push(request.postDataJSON());
        return route.fulfill({ json: { status: 'password' } });
      }
      rejected.push(request.method() + ' ' + request.resourceType());
      return route.abort();
    });
    const exercise = reader ? await prepareVisitorFlow(phone, site, token) : undefined;
    for (const [view, name] of [
      ['steps', 'Step by step'],
      ['pdf', 'Live PDF'],
    ] as const) {
      const region = panel.getByRole('region', { name, exact: true });
      const image = region.getByRole('img', { name: name + ' QR code', exact: true });
      const address = await readVisitorCode(image);
      const expected = site + '#' + view + '=' + token;
      expect(address, name + ' displayed QR').toBe(expected);
      const visitor = await phone.newPage();
      // Each visit needs its own document. The real reader clears the fragment on startup.
      let arrival = '';
      visitor.once('framenavigated', (frame) => {
        arrival = frame.url();
      });
      await visitor.goto(address);
      expect(arrival).toBe(expected);
      expect(destination(new URL(arrival).hash)).toEqual({ view, token });
      if (reader) {
        await expect(
          visitor.getByRole('heading', { name: 'Open a protected guide' }),
        ).toBeVisible();
        await expect(visitor).toHaveURL(site);
        expect(views.splice(0)).toEqual([{ view, token }]);
        await exercise?.(visitor, view);
      } else {
        await expect(visitor).toHaveURL(expected);
      }
      await visitor.close();
    }
    expect(rejected).toEqual([]);
  } finally {
    await phone.close();
  }
}

// The isolated service answers each displayed label independently. Its scripted
// approval and revocation have no effect outside this browser context.
async function prepareVisitorFlow(phone: BrowserContext, site: string, token: string) {
  const source = await phone.newPage();
  await source.setContent('<h1>INS-10 · Revision 4</h1><p>Check the blue clip.</p>');
  const bytes = await source.pdf({ format: 'Letter' });
  await source.close();
  const current = {
    title: 'Verify clip spacing',
    procedure_id: 'INS-10',
    revision: '4',
    language: 'en',
    languages: ['en'],
    printable: true,
  };
  const steps = (revision: string): PublicGuide => ({
    ...current,
    status: 'steps',
    revision,
    steps: [
      {
        title: 'Inspect the clip',
        instruction: revision === '3' ? 'Check the red clip.' : 'Check the blue clip.',
        expected: 'The clip sits flat.',
      },
    ],
  });
  const pdf: PublicGuide = {
    ...current,
    status: 'pdf',
    name: 'INS-10-rev-4-en.pdf',
    mime: 'application/pdf',
    data: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };

  return async (page: Page, view: 'steps' | 'pdf') => {
    const fromSteps = view === 'steps';
    const password = 'y'.repeat(20); // Matches the isolated publisher fixture.
    const session = (fromSteps ? 's' : 'p').repeat(43);
    const granted = { token, language: 'en', session };
    const pinned = { ...granted, view: 'status' as const, revision: '4' };
    const denied: PublicGuide | null = fromSteps ? null : { status: 'password' };
    const replies: [ReadPostWritable, PublicGuide | null][] = [
      [
        { token, view, password },
        { ...(fromSteps ? steps('3') : pdf), session },
      ],
      [{ ...granted, view: 'steps' }, steps('4')],
      [{ ...granted, view: 'pdf' }, pdf],
      [pinned, { ...current, status: 'status' }],
      [pinned, denied],
      [{ token, view: 'pdf' }, denied],
    ];
    const files: string[] = [];
    page.on('download', (file) => files.push(file.suggestedFilename()));
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let pending = false;
    let unexpected = 0;
    // Only override this page's exact view endpoint after its original password prompt.
    await page.route(site + 'api/view', async (route) => {
      const req = route.request();
      const h = await req.allHeaders();
      const next = replies.shift();
      if (
        !next ||
        req.method() !== 'POST' ||
        h.origin !== new URL(site).origin ||
        h['x-pcmrp-contract'] !== 'companion-v1' ||
        h.authorization ||
        h.cookie ||
        h.referer ||
        h['x-companion-session'] ||
        h['x-pcmrp-command-id'] ||
        !isDeepStrictEqual(req.postDataJSON(), next[0])
      ) {
        unexpected++;
        return route.abort();
      }
      const [query, reply] = next;
      if (query.view === 'status' && reply === denied) {
        pending = true;
        await hold;
      }
      const headers = { 'Cache-Control': 'no-store' };
      return reply
        ? route.fulfill({ headers, json: reply })
        : route.fulfill({ headers, status: 404, json: { error: 'not_found' } });
    });

    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const revision = (n: string) => page.getByText('INS-10 · Revision ' + n, { exact: true });
    await page.getByLabel('Visitor password').fill(password);
    await button('Open guide').click();
    if (fromSteps) {
      await expect(revision('3')).toBeVisible();
      await expect(page.getByText('Check the red clip.')).toBeVisible();
      await button('Refresh').click();
    } else {
      await expect(button('Download PDF')).toBeEnabled();
      await button('Step by step').click();
    }
    await expect(revision('4')).toBeVisible();
    await expect(page.getByText('Check the blue clip.')).toBeVisible();
    await button('Live PDF').click();
    await expect(revision('4')).toBeVisible();
    await expect(page.getByText('Page 1 of 1', { exact: true })).toBeVisible();
    await Promise.all([page.waitForEvent('download'), button('Download PDF').click()]);
    await expect(button('Download PDF')).toBeEnabled();
    try {
      await button('Download PDF').click();
      await expect.poll(() => pending).toBe(true);
      await expect(button('Checking access…')).toBeDisabled();
      expect(files).toEqual(['INS-10-rev-4-en.pdf']);
    } finally {
      release();
    }
    const alert = page.getByRole('alert');
    await expect(alert).toContainText(fromSteps ? 'guide is unavailable' : 'password expired');
    await expect(page.locator('canvas')).toHaveCount(0);
    await expect(button('Download PDF')).toHaveCount(0);
    await button('Try again').click();
    if (fromSteps) await expect(alert).toContainText('guide is unavailable');
    else await expect(page.getByLabel('Visitor password')).toHaveValue('');
    await expect(page).toHaveURL(site);
    expect(await page.evaluate(() => sessionStorage.length + localStorage.length)).toBe(0);
    expect(files).toEqual(['INS-10-rev-4-en.pdf']);
    expect([unexpected, replies.length]).toEqual([0, 0]);
  };
}
