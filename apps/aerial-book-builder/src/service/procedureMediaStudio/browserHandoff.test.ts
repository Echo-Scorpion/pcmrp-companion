import { beforeEach, expect, it, vi } from 'vitest';
import type { BrowserCapture } from '../../../../companion-capture/format.mjs';
import { newProcedure, newStep } from '../procedureWork';
import { browserReview } from './browserHandoff';
import { captureStep } from './captureStep';
import { checkCue, planSequence } from './sequence';
import type { Video } from './video';

vi.mock('./captureStep', () => ({ captureStep: vi.fn() }));
const capture = (): BrowserCapture => ({
  video: new File(['private original'], 'test.webm', { type: 'video/webm' }),
  duration: 80_000,
  steps: [
    { from: 0, to: 2000, title: 'Open', caption: 'Select job 0041.' },
    { from: 2500, to: 80_000, title: 'Verify', caption: 'Check 12.50 mm.' },
  ],
});
const video = { duration: 80, frame: { videoWidth: 1280, videoHeight: 720 } } as Video;
const draft = () => ({
  ...newProcedure({}),
  translations: [{ language: 'es', title: 'Prueba', steps: [newStep()] }],
});
const signal = new AbortController().signal;
const picture = vi.mocked(captureStep);
beforeEach(() => {
  picture.mockReset();
  picture.mockImplementation(async (_video, cue) => ({
    ...cue,
    preview: 'local',
    image: {
      file: new Blob(['pic'], { type: 'image/png' }),
      media: { sha256: 'a'.repeat(64), role: 'show', mime: 'image/png', alt: cue.title, size: 3 },
    },
  }));
});

it('imports local stills and reviewed instructions without copying the source file, timings, or media paths into the draft', async () => {
  const original = draft();
  const { shots, proposal } = await browserReview(original, capture(), video, signal, vi.fn());
  expect(shots[1].timing).toEqual({ from: 2500, to: 80_000 });
  expect(shots[1].frame).toBeGreaterThanOrEqual(2500);
  expect(shots[1].frame).toBeLessThan(80000);
  expect(shots[1].range).toBeUndefined();
  expect(proposal.content.steps[0]).toMatchObject({
    title: 'Open',
    instruction: 'Select job 0041.',
  });
  expect(proposal.content.steps[1].instruction).toBe('Check 12.50 mm.');
  expect(proposal.items.every((item) => item.file.type === 'image/png')).toBe(true);
  expect(JSON.stringify(proposal.content)).not.toMatch(
    /test.webm|private original|timing|preview|planned_seconds/,
  );
  expect(proposal.content.translations![0].steps[1].captions).toEqual(['']);
  expect(original).toEqual(draft());
  const changed = {
    ...shots[1],
    instruction: 'Read 12.50 mm.',
    timing: { from: 2500, to: 4500 },
    frame: 3000,
  };
  const next = await planSequence(original, [changed, shots[0]], 80_000);
  expect(next.content.steps.map((s) => s.instruction)).toEqual([
    'Read 12.50 mm.',
    'Select job 0041.',
  ]);
});

it('requires real playback dimensions, matching duration and enough draft room before extracting anything', async () => {
  const full = draft();
  full.steps = Array.from({ length: 40 }, newStep);
  full.translations = [];
  for (const playback of [
    { ...video, duration: 14 },
    { ...video, frame: { videoWidth: 99999, videoHeight: 99999 } },
    { ...video, duration: NaN },
  ])
    await expect(
      browserReview(draft(), capture(), playback as Video, signal, vi.fn()),
    ).rejects.toThrow();
  await expect(browserReview(full, capture(), video, signal, vi.fn())).rejects.toThrow(
    /available|room/i,
  );
  expect(picture).not.toHaveBeenCalled();
});

it('stops between frames and rejects edited markers that no longer enclose their picture', async () => {
  const controller = new AbortController();
  picture.mockImplementationOnce(async () => {
    controller.abort();
    throw controller.signal.reason;
  });
  await expect(
    browserReview(draft(), capture(), video, controller.signal, vi.fn()),
  ).rejects.toThrow();
  expect(picture).toHaveBeenCalledOnce();
  const cue = {
    title: 'Open',
    instruction: 'Select job 0041.',
    frame: 4500,
    timing: { from: 1000, to: 4500 },
  };
  expect(() => checkCue(cue, 5000)).toThrow();
  expect(() => checkCue({ ...cue, frame: 1200, instruction: 'x'.repeat(1201) }, 5000)).toThrow();
  expect(() => checkCue({ ...cue, frame: 1200, range: { from: 800, to: 1400 } }, 5000)).toThrow();
});
