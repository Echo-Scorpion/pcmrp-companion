import { DocumentInput } from '../controlledMedia/DocumentInput';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ProcedureContent } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { issueText, UiFailure } from '../interfaceLanguage/issue';
import {
  hasMarkGap,
  markTimes,
  narrationCues,
  regroupNarration,
  reviewedNarration,
  sceneCues,
  type NarrationSegment,
  type Scene,
  type SuggestedCue,
} from './automaticSteps';
import { captureStep, type PreviewShot } from './captureStep';
import { readCaptions } from './captions';
import { scanStills, suggestionLimit } from './scanStills';
import { planSequence, room } from './sequence';
import type { Video } from './video';

type Suggestions = {
  cues: SuggestedCue[];
  scenes?: Scene[];
  previous?: Suggestions;
};
export type VideoReview = {
  shots: (PreviewShot & SuggestedCue)[];
  proposal?: Awaited<ReturnType<typeof planSequence>>;
  automatic?: Suggestions;
};
export type ReadNarration = (signal: AbortSignal) => Promise<readonly NarrationSegment[]>;
type Props = {
  draft: ProcedureContent;
  video: Video;
  automatic?: Suggestions;
  readNarration?: ReadNarration;
  recordingAudio?: boolean;
  disabled: boolean;
  lock: (busy: boolean) => void;
  reviewed: (result: VideoReview) => void;
};

export function AutomaticVideo({
  draft,
  video,
  automatic,
  readNarration,
  disabled,
  lock,
  reviewed,
  recordingAudio,
}: Props) {
  const t = useUiText();
  const [error, warn] = useState('');
  const [busy, progress] = useState('');
  const [pending, setPending] = useState<Suggestions>();
  const spoken = !pending?.scenes;
  const [editing, setEditing] = useState<number>();
  const work = useRef<AbortController | null>(null);
  const captions = useRef<HTMLInputElement>(null);
  const canScan = !suggestionLimit(video) && /^(en|es)(-|$)/i.test(draft.language);
  const duration = Math.floor(video.duration * 1000);
  const { available } = room(draft);
  useLayoutEffect(() => () => work.current?.abort(), []);
  if (!available) return null;
  function stop() {
    work.current?.abort();
    work.current = null;
    progress('');
    warn('');
    lock(!!pending);
  }
  function cancel() {
    setPending(undefined);
    setEditing(undefined);
    warn('');
    lock(false);
  }
  function show(next: Suggestions) {
    lock(true);
    setEditing(undefined);
    setPending(next);
    warn('');
  }
  function change(cues: SuggestedCue[]) {
    // New words, a removal or a clip choice invalidate every older grouping.
    // Going back must not restore a discarded line or an uncorrected quantity.
    setPending({ cues });
    warn('');
  }
  function option(direction: 'fewer' | 'more'): Suggestions | undefined {
    if (!pending || busy) return;
    const count = pending.cues.length + (direction === 'fewer' ? -1 : 1);
    if (count < 1 || count > available) return;
    // Reversing a change restores the exact reviewed marks, including gaps.
    // Thus the history moves in one direction and never exceeds 40 entries.
    if (pending.previous?.cues.length === count) return pending.previous;
    const { scenes } = pending;
    if (scenes && (count < 2 || count > scenes.length)) return;
    try {
      const cues = scenes
        ? sceneCues(scenes, duration, available, draft.language, count)
        : regroupNarration(pending.cues, direction, duration, available);
      if (cues.length === count) return { cues, scenes, previous: pending };
    } catch (cause) {
      // Incomplete edits can still be fixed here. Preview reports the error.
      if (!(cause instanceof UiFailure)) throw cause;
    }
  }
  const fewer = option('fewer');
  const more = option('more');
  async function prepare(source: 'screen' | 'voice' | 'pictures' | File) {
    if (work.current || disabled) return;
    const controller = new AbortController();
    work.current = controller;
    const { signal } = controller;
    warn('');
    lock(true);
    progress(
      typeof source !== 'string'
        ? t('Reading captions on this device…')
        : source === 'screen'
          ? t('Checking screen changes on this device…')
          : source === 'voice'
            ? t('Preparing local narration…')
            : t('Preparing pictures…'),
    );
    try {
      if (source === 'pictures' && pending) {
        const shots: PreviewShot[] = [];
        const ready = spoken ? reviewedNarration(pending.cues, duration, available) : pending.cues;
        for (const cue of ready) {
          signal.throwIfAborted();
          shots.push(await captureStep(video, cue, signal, progress, [], t));
        }
        signal.throwIfAborted();
        const proposal = await planSequence(draft, shots, duration);
        signal.throwIfAborted();
        cancel();
        reviewed({ shots, proposal, automatic: pending });
        return;
      }
      if (typeof source !== 'string') {
        const segments = await readCaptions(source, duration, available, signal);
        signal.throwIfAborted();
        show({ cues: narrationCues(segments, duration, available) });
      } else if (source === 'voice' && readNarration) {
        const result = await readNarration(signal);
        signal.throwIfAborted();
        show({ cues: narrationCues(result, duration, available) });
      } else if (source === 'screen' && canScan && available >= 2) {
        const stills = await scanStills(video, signal, () => {});
        signal.throwIfAborted();
        if (!stills.length)
          throw new UiFailure(
            'No clear scene changes found. Choose frames by hand with the slider or Frame seconds.',
          );
        const scenes = stills.map(({ at, area }) => ({ at, area }));
        const count = Math.min(scenes.length, available);
        show({ scenes, cues: sceneCues(scenes, duration, available, draft.language, count) });
      } else throw Error();
    } catch (error) {
      if (signal.aborted) return;
      lock(!!pending);
      warn(
        error instanceof UiFailure
          ? issueText(error, t)
          : t('Check the recording and try again. No steps were added.'),
      );
    } finally {
      if (work.current === controller) {
        work.current = null;
        progress('');
      }
    }
  }
  return (
    <section className="lean-stack tight">
      {busy ? (
        <div className="lean-actions">
          <span role="status">{busy}</span>
          <button type="button" onClick={stop}>
            {t('Stop preparation')}
          </button>
        </div>
      ) : pending ? (
        <>
          <h3>{t('Review suggested steps')}</h3>
          <p>
            {t(
              'Check every proposed instruction before preparing pictures. Existing captured steps stay in the original recording.',
            )}
          </p>
          <div className="lean-actions">
            <button type="button" disabled={!fewer} onClick={() => fewer && show(fewer)}>
              {t('Fewer steps')}
            </button>
            <span role="status">
              {pending.cues.length} {t('of')} {available} {t('available')}
            </span>
            <button type="button" disabled={!more} onClick={() => more && show(more)}>
              {t('More steps')}
            </button>
            {pending.previous && (
              <button type="button" onClick={() => pending.previous && show(pending.previous)}>
                {t('Back to previous steps')}
              </button>
            )}
          </div>
          <small>
            {spoken
              ? t(
                  'Combine instructions or split complete sentences. Check the suggested times. Steps with clips stay unchanged.',
                )
              : t('Choose how many scene changes to review. Only the detected views are used.')}
          </small>
          <ol>
            {pending.cues.map((cue, n) => (
              <li key={cue.frame}>
                <strong>{markTimes(cue)}</strong>{' '}
                {editing === cue.frame ? (
                  <textarea
                    lang={draft.language}
                    dir="auto"
                    rows={2}
                    maxLength={1200}
                    aria-label={t('Edit suggested step') + ' ' + (n + 1)}
                    value={cue.instruction ?? ''}
                    onChange={(e) =>
                      change(
                        pending.cues.map((item) =>
                          item.frame === cue.frame
                            ? { ...item, instruction: e.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                ) : (
                  <bdi className="video-instruction">{cue.instruction}</bdi>
                )}
                {spoken && (
                  <div className="lean-actions">
                    {typeof VideoEncoder !== 'undefined' &&
                      cue.timing &&
                      cue.timing.to - cue.timing.from < 60000 && (
                        <label className="lean-check">
                          <input
                            type="checkbox"
                            disabled={hasMarkGap(cue)}
                            checked={!!cue.range}
                            onChange={(event) =>
                              change(
                                pending.cues.map((item, index) =>
                                  n === index
                                    ? {
                                        ...item,
                                        range: event.target.checked ? item.timing : undefined,
                                      }
                                    : item,
                                ),
                              )
                            }
                          />
                          {t('Include a silent clip')} {n + 1}
                        </label>
                      )}
                    {editing !== cue.frame && (
                      <button type="button" onClick={() => setEditing(cue.frame)}>
                        {t('Edit suggested step')} {n + 1}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (pending.cues.length === 1) {
                          cancel();
                          if (automatic) reviewed({ shots: [] });
                          return;
                        }
                        if (editing === cue.frame) setEditing(undefined);
                        change(pending.cues.filter((item) => item.frame !== cue.frame));
                      }}
                    >
                      {t('Remove suggestion')} {n + 1}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ol>
          <div className="lean-actions">
            {spoken && (
              <small>
                {t(
                  'Check every number, part and warning against the recording. Edit or remove any incorrect step.',
                )}
              </small>
            )}
            <button type="button" className="lean-primary" onClick={() => void prepare('pictures')}>
              {t('Use these steps for preview')}
            </button>
            <button type="button" onClick={cancel}>
              {t('Keep existing previews')}
            </button>
          </div>
        </>
      ) : automatic ? (
        <div className="lean-actions">
          <button type="button" disabled={disabled} onClick={() => show(automatic)}>
            {t('Review suggestions again')}
          </button>
        </div>
      ) : (
        <>
          <div className="lean-actions">
            {canScan && (
              <button
                type="button"
                disabled={disabled || available < 2}
                onClick={() => void prepare('screen')}
              >
                {t('Draft steps from screen changes')}
              </button>
            )}
            {readNarration && (
              <button type="button" disabled={disabled} onClick={() => void prepare('voice')}>
                {recordingAudio ? t('Draft from recording audio') : t('Draft from narration')}
              </button>
            )}
            <button type="button" disabled={disabled} onClick={() => captions.current?.click()}>
              {t('Draft from captions')}
            </button>
            <DocumentInput
              hidden
              ref={captions}
              accept=".vtt,.srt,text/vtt,application/x-subrip"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void prepare(file);
              }}
              disabled={disabled}
            />
          </div>
          <small>
            {t('Choose a matching VTT or SRT file. Each caption becomes one editable step.')}
          </small>
          {canScan && (
            <small>
              {available < 2
                ? t('Choose two or more distinct frames that fit this draft and recording.')
                : t(
                    'Screen changes give comparison prompts only. Replace them with the actual actions after watching the video.',
                  )}
            </small>
          )}
          {readNarration && (
            <small>
              {recordingAudio
                ? t(
                    'Use the built-in AI on this device to transcribe this recording. Check all words and times. The audio stays here.',
                  )
                : t(
                    'Check the narration and time ranges. Review the pictures before adding anything to your draft.',
                  )}
            </small>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="lean-problem">
          {error}
        </p>
      )}
    </section>
  );
}
