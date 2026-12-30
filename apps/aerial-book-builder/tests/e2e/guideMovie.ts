import { chromium, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { encodeGuideFrames } from './guideEncoder';
import type { RecordingId } from '../../src/service/guides/recordings';
import {
  GuideSequence,
  fps,
  framePlan,
  screen,
  visibleTarget,
  type GuideRun,
  type Point,
  type Target,
} from './guideFrames';

export { screen, type GuideRun };
export const button = (area: Page | Locator, name: string) =>
  area.getByRole('button', { name, exact: true });
export const nav = (page: Page, name: string) =>
  button(page.getByRole('navigation', { name: 'Workflows' }), name);

export async function home(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await expect(page.getByRole('navigation', { name: 'Workflows' })).toHaveAttribute(
    'data-navigation',
    'side',
  );
}

export type GuideStory = (film: GuideMovie, page: Page) => Promise<void>;
export type GuideStories<Captions extends Record<string, readonly string[]>> = Record<
  keyof Captions,
  GuideStory
>;

async function encode(frames: Buffer[], dest: string) {
  // Playwright installs a small, version-matched FFmpeg alongside Chromium.
  // Use that executable directly, never a shell or an arbitrary PATH entry.
  const bundle = createRequire(resolve('package.json')).resolve('playwright-core/package.json');
  const { browsers } = JSON.parse(await readFile(join(dirname(bundle), 'browsers.json'), 'utf8'));
  const { revision } = browsers.find((item: { name: string }) => item.name === 'ffmpeg');
  const root = chromium.executablePath().replace(/[\\/]chromium-\d+[\\/].*$/, '');
  const binary =
    process.platform === 'win32'
      ? 'ffmpeg-win64.exe'
      : process.platform === 'darwin'
        ? 'ffmpeg-mac'
        : 'ffmpeg-linux';
  const executable = join(root, 'ffmpeg-' + revision, binary);
  await encodeGuideFrames(frames, () => startEncoder(executable, dest));
}

function startEncoder(executable: string, dest: string) {
  const encoder = spawn(
    executable,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'image2pipe',
      '-framerate',
      String(fps),
      '-c:v',
      'mjpeg',
      '-i',
      'pipe:0',
      '-an',
      '-c:v',
      'libvpx',
      '-b:v',
      '2400k',
      '-crf',
      '10',
      // Each full frame repeats the whole desktop. Bound seeks to 80 frames at
      // five fps and keep the recorded steps, resolution and quality unchanged.
      '-g',
      String(fps * 16),
      '-pix_fmt',
      'yuv420p',
      '-deadline',
      'realtime',
      '-cpu-used',
      '5',
      '-threads',
      '1',
      '-f',
      'webm',
      '-y',
      dest,
    ],
    { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] },
  );
  let errors = '';
  encoder.stderr.on('data', (chunk: Buffer) => {
    errors = (errors + chunk).slice(-2000);
  });
  const result = new Promise<void>((ok, fail) => {
    encoder.on('error', fail);
    encoder.on('close', (code) => {
      if (code === 0) ok();
      else fail(new Error('Guide encoder returned ' + code + '. ' + errors));
    });
  });
  return { input: encoder.stdin, closed: result };
}

// Decorate the actual, entire viewport. Never redraw a control or transform,
// crop or magnify the screenshot. A moving pointer and a brief press show the
// action. The caption sits outside the video in the Companion player.
async function highlight(
  page: Page,
  box: Target,
  previous: Point | undefined,
  click: boolean,
  needsPoster: boolean,
) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(requestAnimationFrame);
  });
  const frame = await page.screenshot({
    type: 'png',
    scale: 'css',
    animations: 'disabled',
    caret: 'hide',
  });
  const plan = framePlan(box, previous, click);
  const data = await page.evaluate(
    async ({ source, plan, screen, needsPoster }) => {
      const photo = new Image();
      photo.src = 'data:image/png;base64,' + source;
      await photo.decode();
      if (photo.width !== screen.width || photo.height !== screen.height)
        throw new Error('Unexpected tutorial viewport');
      const canvas = document.createElement('canvas');
      canvas.width = screen.width;
      canvas.height = screen.height;
      const ctx = canvas.getContext('2d')!;
      const { outline } = plan;
      const render = (marker: (typeof plan.travel)[number] | null) => {
        ctx.drawImage(photo, 0, 0);
        const rect = new Path2D();
        rect.roundRect(outline.x, outline.y, outline.width, outline.height, 5);
        const surround = new Path2D(rect);
        surround.rect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = 'rgba(0,0,0,.11)';
        ctx.fill(surround, 'evenodd');
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = outline.stroke;
        ctx.stroke(rect);
        ctx.strokeStyle = '#ee2924';
        ctx.lineWidth = 2;
        ctx.stroke(rect);
        if (marker !== null) {
          const { point, pulse } = marker;
          ctx.save();
          ctx.translate(point.x, point.y);
          ctx.scale(point.scaleX, point.scaleY);
          if (pulse) {
            ctx.beginPath();
            ctx.arc(0, 0, pulse, 0, Math.PI * 2);
            ctx.strokeStyle = '#ff6d5f';
            ctx.lineWidth = 4;
            ctx.stroke();
          }
          const arrow = new Path2D('M0 0 L3 25 L9 19 L14 29 L19 26 L14 16 L23 16 Z');
          ctx.lineJoin = 'round';
          ctx.strokeStyle = '#101012';
          ctx.lineWidth = 2;
          ctx.fillStyle = 'white';
          ctx.fill(arrow);
          ctx.stroke(arrow);
          ctx.restore();
        }
        return canvas.toDataURL('image/jpeg', 0.97).split(',')[1];
      };
      const travel = plan.travel.map(render);
      const rest = render(plan.rest);
      // The cover uses the same clear canvas, before the click indicator.
      // Encode it once from the original pixels, separately from the video.
      const poster = needsPoster ? canvas.toDataURL('image/jpeg', 0.88).split(',')[1] : undefined;
      return { travel, rest, poster, press: plan.press.map(render) };
    },
    { source: frame.toString('base64'), plan, screen, needsPoster },
  );
  const jpg = (value: string) => Buffer.from(value, 'base64');
  return {
    target: plan.target,
    travel: data.travel.map(jpg),
    rest: jpg(data.rest),
    poster: data.poster === undefined ? undefined : jpg(data.poster),
    press: data.press.map(jpg),
  };
}

export class GuideMovie {
  readonly page: Page;
  readonly id: RecordingId;
  private readonly sequence: GuideSequence<Buffer>;
  private previous?: Point;
  private previousPage?: Page;
  private readonly run: GuideRun;
  constructor(page: Page, id: RecordingId, run: GuideRun) {
    this.page = page;
    this.id = id;
    this.run = run;
    this.sequence = new GuideSequence(id, run);
  }

  // A matching total alone misses a moved action that shifts a chapter jump.
  chapter(title: string) {
    this.sequence.chapter(title);
  }

  async show(locator: Locator, click = false) {
    const current = this.sequence.current;
    // Courses can move from the desktop to an isolated tablet and back.
    // Read the target's own page at native size, without cropping the view.
    const page = locator.page();
    expect(page.viewportSize(), current.text).toEqual(screen);
    // The renderer replaces rows when search or a Book preview completes.
    // Repeat only the read and trial, never the actual click or a submission.
    await expect(locator, current.text).toBeVisible();
    const bounds: Target = { x: 0, y: 0, width: 0, height: 0 };
    await expect(async () => {
      if (click) await locator.click({ trial: true, timeout: 2500 });
      else await locator.scrollIntoViewIfNeeded({ timeout: 2500 });
      const before = await locator.boundingBox({ timeout: 2500 });
      if (!before) throw new Error('Missing target for ' + current.text);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(requestAnimationFrame);
      });
      await expect(locator, current.text).toBeInViewport({ timeout: 2500 });
      const after = await locator.boundingBox({ timeout: 2500 });
      expect(after, current.text).toEqual(before);
      Object.assign(bounds, before);
    }).toPass({ timeout: 12000, intervals: [80, 180, 350] });
    const box = visibleTarget(bounds, current.text);
    // Exercise the same controls and caption bounds without rendering a frame.
    if (this.run === 'rehearse') {
      this.sequence.advance();
      return;
    }
    const shot = await highlight(
      page,
      box,
      page === this.previousPage ? this.previous : undefined,
      click,
      this.sequence.needsPoster,
    );
    this.previousPage = page;
    this.sequence.advance(shot);
    this.previous = shot.target;
  }

  async click(locator: Locator) {
    await this.show(locator, true);
    await locator.click();
  }

  async fill(locator: Locator, value: string) {
    await locator.fill(value);
    await this.show(locator);
  }

  async save(info: TestInfo) {
    const { frames, poster } = this.sequence.finish();
    if (this.run === 'rehearse') return;
    const detached = info.config.configFile?.endsWith('playwright.detached.config.ts');
    const out = resolve(detached ? '../../tmp/skills-web' : 'dist', 'companion-guides');
    const movie = info.outputPath(this.id + '.webm');
    await encode(frames, movie);
    await mkdir(out, { recursive: true });
    await copyFile(movie, join(out, this.id + '.webm'));
    await writeFile(join(out, this.id + '.jpg'), poster!);
    frames.length = 0;
  }
}
