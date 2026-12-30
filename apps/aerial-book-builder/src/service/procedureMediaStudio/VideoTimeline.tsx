import { formatUi, issueText } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { Pause, Play } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ProcedureContent } from '../generated/types.gen';
import type { SopAttachment } from '../sopFiles';
import { captureStep, type PreviewShot } from './captureStep';
import { AutomaticVideo, type VideoReview, type ReadNarration } from './AutomaticVideo';
import { checkMarkedMedia, hasMarkGap, markTimes } from './automaticSteps';
import { draw } from './render';
import { milliseconds, planSequence, room } from './sequence';
import { ShotReview } from './ShotReview';
import { StillSuggestions } from './StillSuggestions';
import { usePreview } from './usePreview';
import { useStillSuggestions } from './useStillSuggestions';
import { VideoRedactions } from './VideoRedactions';
import type { Mask } from './areaMask';
import type { Video } from './video';

type Props = {
  video: Video;
  initial?: VideoReview;
  readNarration?: ReadNarration;
  recordingAudio?: boolean;
  name: string;
  draft: ProcedureContent;
  apply: (content: ProcedureContent, at: number, items: SopAttachment[]) => void;
};

export function VideoTimeline({
  video,
  initial,
  name,
  draft,
  apply,
  readNarration,
  recordingAudio,
}: Props) {
  const t = useUiText();
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [{ shots, proposal, automatic }, review] = useState<VideoReview>(initial ?? { shots: [] });
  const [preparing, lock] = useState(false);
  const [editing, edit] = useState<number>();
  const [title, setTitle] = useState('');
  const [instruction, setInstruction] = useState('');
  const [clipIncluded, includeClip] = useState(false);
  const [masks, mask] = useState<Mask[]>([]);
  const [typed, type] = useState<string>();
  const [range, trim] = useState<{ from: string; to: string }>();
  const [busy, progress] = useState('');
  const [error, warn] = useState('');
  const { at, available } = room(draft);
  const { time, state, select, pause } = usePreview(video);
  const suggestions = useStillSuggestions(video);
  const locked = preparing || !!busy || !!suggestions.busy;
  const duration = Math.floor(video.duration * 1000);
  const cursor = Math.min(duration - 1, Math.round(time * 1000));
  const frame = typed === undefined ? cursor : milliseconds(typed);
  const positionValid = Number.isSafeInteger(frame) && frame >= 0 && frame < duration;
  const playing = state === 'playing';
  const editingShot = editing === undefined ? undefined : shots[editing];
  const marked = !!editingShot?.timing;
  const interrupted = editingShot && hasMarkGap(editingShot);
  const dirty = editing !== undefined || !!title || !!instruction || !!range || masks.length > 0;
  const changing = dirty || suggestions.selected !== undefined;
  const full = available === shots.length && editing === undefined;
  function jumpTo(target: HTMLElement | null) {
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: target === heading.current ? 'start' : 'center' });
  }
  useLayoutEffect(() => () => pending.current?.abort(), []);
  useLayoutEffect(() => {
    if (state === 'ready' || state === 'playing') draw(canvas.current!, video, masks);
  }, [state, time, video, masks]);

  function jump(value: string) {
    warn('');
    type(value);
    const pos = milliseconds(value);
    if (pos >= 0 && pos < duration) void select(pos / 1000);
    else pause();
  }
  function reset(i?: number) {
    suggestions.select(undefined);
    const current = i === undefined ? undefined : shots[i];
    edit(i);
    setTitle(current?.title ?? '');
    setInstruction(current?.instruction ?? '');
    includeClip(!!current?.range);
    mask(current?.masks ?? []);
    const span = current?.range ?? current?.timing;
    trim(span ? { from: String(span.from / 1000), to: String(span.to / 1000) } : undefined);
    warn('');
    if (current) {
      jump(String(current.frame / 1000));
      field.current?.focus();
    }
  }
  async function revise(reordered?: PreviewShot[]) {
    if (pending.current || suggestions.busy) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    warn('');
    progress(reordered ? t('Checking the sequence…') : t('Preparing the frame…'));
    try {
      const next = reordered ?? shots.slice();
      if (!reordered) {
        const span = range
          ? { from: milliseconds(range.from), to: milliseconds(range.to) }
          : undefined;
        const cue = {
          title,
          instruction,
          frame,
          ...(editingShot?.sourceMarks && { sourceMarks: editingShot.sourceMarks }),
          timing: marked ? span : undefined,
          range: clipIncluded ? span : undefined,
        };
        checkMarkedMedia(cue);
        const shot = await captureStep(video, cue, signal, progress, masks, t);
        next[editing ?? next.length] = shot;
      }
      signal.throwIfAborted();
      const candidate = next.length ? await planSequence(draft, next, duration) : undefined;
      signal.throwIfAborted();
      review({ shots: next, proposal: candidate });
      if (!reordered) {
        if (suggestions.selected !== undefined) suggestions.dismiss(suggestions.selected);
        reset();
      }
    } catch (cause) {
      if (!signal.aborted)
        warn(
          cause instanceof Error && !(cause instanceof DOMException)
            ? issueText(cause, t)
            : t('Could not prepare this step. Try another frame or a shorter clip.'),
        );
    } finally {
      pending.current = null;
      if (!signal.aborted) progress('');
    }
  }
  function insert() {
    if (!proposal || changing || pending.current || suggestions.busy) return;
    try {
      apply(proposal.content, proposal.at, proposal.items);
    } catch (cause) {
      warn(
        cause instanceof Error ? issueText(cause, t) : t('Reopen the draft before adding steps.'),
      );
    }
  }
  return (
    <div className="lean-stack">
      <div className="video-origin">
        <bdi>{name}</bdi>
        <small>
          {(duration / 1000).toFixed(3)} {t('seconds · Silent preview')}
        </small>
        {proposal && (
          <button
            type="button"
            className="lean-link video-jump"
            disabled={locked}
            onClick={() => jumpTo(heading.current)}
          >
            {t('See')} {shots.length} {shots.length === 1 ? t('preview') : t('previews')}
          </button>
        )}
      </div>
      {initial && (
        <small>
          {t(
            'Each marked step starts with a picture from the middle of its range. Use Edit to adjust the frame, times or instruction. Check all previews before adding steps.',
          )}
        </small>
      )}
      {(!shots.length || shots === initial?.shots || automatic) && (
        <AutomaticVideo
          draft={draft}
          video={video}
          automatic={automatic}
          readNarration={readNarration}
          recordingAudio={recordingAudio}
          disabled={!!busy || !!suggestions.busy || changing || state !== 'ready'}
          lock={lock}
          reviewed={(result) => {
            review(result);
            suggestions.dismiss();
            jump('0');
            requestAnimationFrame(() => jumpTo(heading.current));
          }}
        />
      )}
      {!full && (
        <StillSuggestions
          model={suggestions}
          disabled={preparing || !!busy || dirty || playing || state === 'seeking'}
          preview={(at) => {
            suggestions.select(at);
            jump(String(at / 1000));
            field.current?.focus({ preventScroll: true });
            slider.current?.scrollIntoView({ block: 'center' });
          }}
        />
      )}
      <fieldset className="studio-fields video-sequence" disabled={locked} inert={locked}>
        <div className="lean-stack tight">
          <div className="studio-stage">
            <canvas ref={canvas} role="img" aria-label={t('Selected video frame')} />
          </div>
          {!full && (
            <VideoRedactions key={editing ?? 'new'} video={video} masks={masks} change={mask} />
          )}
          <div className="video-track">
            {shots.map((shot, i) => (
              <span key={i} aria-hidden style={{ left: (100 * shot.frame) / duration + '%' }} />
            ))}
            <input
              ref={slider}
              type="range"
              aria-label={t('Video position')}
              min={0}
              max={duration - 1}
              step={1}
              value={cursor}
              onChange={(event) => jump(String(Number(event.target.value) / 1000))}
            />
          </div>
          <div className="video-seek">
            <button
              type="button"
              onClick={() => {
                type(undefined);
                if (playing) pause();
                else void select(cursor >= duration - 1 ? 0 : cursor / 1000, duration / 1000);
              }}
            >
              {playing ? (
                <>
                  <Pause size={15} />
                  {t('Pause')}
                </>
              ) : (
                <>
                  <Play size={15} />
                  {t('Play')}
                </>
              )}
            </button>
            <label>
              {t('Frame seconds')}
              <input
                type="number"
                min="0"
                max={(duration - 1) / 1000}
                step="0.001"
                value={typed ?? String(cursor / 1000)}
                onChange={(event) => jump(event.target.value)}
                aria-invalid={!positionValid}
              />
            </label>
          </div>
          {state === 'failed' && (
            <p className="lean-problem" role="alert">
              {t('Choose another frame. This one could not be read.')}
            </p>
          )}
          <label>
            {t('Step name')}
            <input
              ref={field}
              value={title}
              maxLength={96}
              placeholder={t('Align the two marks')}
              disabled={full}
              onChange={(event) => {
                warn('');
                setTitle(event.target.value);
              }}
            />
          </label>
          <label>
            {t('Instruction (optional)')}
            <textarea
              rows={2}
              maxLength={1200}
              value={instruction}
              disabled={full}
              onChange={(event) => {
                warn('');
                setInstruction(event.target.value);
              }}
            />
          </label>
          <label className="lean-check">
            <input
              type="checkbox"
              disabled={full || !positionValid || interrupted}
              checked={clipIncluded}
              onChange={(event) => {
                warn('');
                includeClip(event.target.checked);
                if (marked) return;
                trim(
                  event.target.checked
                    ? {
                        from: String(frame / 1000),
                        to: String(Math.min(frame + 5000, duration) / 1000),
                      }
                    : undefined,
                );
              }}
            />
            {t('Include a silent clip')}
          </label>
          {interrupted && (
            <small>
              {t('Mark')} {markTimes(editingShot)}
            </small>
          )}
          {range && (
            <>
              <div className="video-range">
                {(['from', 'to'] as const).map((key) => (
                  <div className="lean-stack tight" key={key}>
                    <label>
                      {key === 'from' ? t('Start seconds') : t('End seconds')}
                      <input
                        type="number"
                        min="0"
                        max={duration / 1000}
                        step="0.001"
                        value={range[key]}
                        onChange={(event) => {
                          warn('');
                          trim({ ...range, [key]: event.target.value });
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className="lean-link"
                      disabled={!positionValid}
                      onClick={() => {
                        warn('');
                        trim({ ...range, [key]: String((frame + Number(key === 'to')) / 1000) });
                      }}
                    >
                      {key === 'from' ? t('Start here') : t('End after frame')}
                    </button>
                  </div>
                ))}
              </div>
              <small>
                {clipIncluded
                  ? t('Choose a still within the clip. Keep it under 60 seconds and up to 8 MiB.')
                  : t('Keep the frame within this step. Only the still picture will be attached.')}
              </small>
            </>
          )}
          <div className="lean-actions">
            <button
              type="button"
              className={proposal ? '' : 'lean-primary'}
              disabled={full || state !== 'ready' || !title.trim()}
              onClick={() => void revise()}
            >
              {editing === undefined ? t('Review step') : t('Update preview')}
            </button>
            {changing && (
              <button type="button" onClick={() => reset()}>
                {t('Discard edits')}
              </button>
            )}
          </div>
          {full && <small>{t('All available steps are in the preview.')}</small>}
          {error && (
            <p role="alert" className="lean-problem">
              {error}
            </p>
          )}
        </div>
        <section className="lean-stack tight">
          <div className="lean-line">
            <h3 ref={heading} tabIndex={-1}>
              {t('Review sequence')}
            </h3>
            <span aria-live="polite">
              {shots.length} {t('of')} {available} {t('available')}
            </span>
            <button
              type="button"
              className="lean-link video-jump"
              onClick={() => jumpTo(slider.current)}
            >
              {t('Back to frames')}
            </button>
          </div>
          <small>
            {at < draft.steps.length
              ? t('Starts in the last step, empty in every language.')
              : formatUi(t('Adds after step {step}.'), { step: at })}{' '}
            {t('Cancel leaves your draft unchanged.')}
          </small>
          {shots.length ? (
            <ShotReview
              shots={shots}
              edit={reset}
              locked={changing || playing}
              change={(next) => void revise(next)}
            />
          ) : (
            <p>
              {t(
                'Choose a frame and give the step a name, then select Review step. Repeat for each action.',
              )}
            </p>
          )}
          {proposal && (
            <>
              <small>
                {(proposal.bytes / 1048576).toFixed(2)} {t('of 24 MiB of procedure media')}
              </small>
              <p>
                {t(
                  'Check every image and clip for private details. Step names become editable captions. Complete instructions, expected results and any translations in the draft.',
                )}
              </p>
              <button type="button" className="lean-primary" onClick={insert} disabled={changing}>
                {t('Add')} {shots.length} {shots.length === 1 ? t('step') : t('steps')}{' '}
                {t('to draft')}
              </button>
              {changing && <small>{t('Review this step or discard its edits first.')}</small>}
            </>
          )}
        </section>
      </fieldset>
      {busy && (
        <p className="video-progress" role="status">
          {busy}
        </p>
      )}
    </div>
  );
}
