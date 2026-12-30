import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Film, Video as CameraIcon } from 'lucide-react';
import { Live } from '../capture/CaptureTools';
import { recordFile, type Active } from '../capture/recordFile';
import type { ProcedureContent } from '../service/generated/types.gen';
import { UiFailure, issueText } from '../service/interfaceLanguage/issue';
import { useUiText } from '../service/interfaceLanguage';
import { silentFormat } from '../service/procedureMediaStudio/capture';
import { hasLocalSpeech, speechLanguage } from '../service/procedureMediaStudio/localSpeech';
import { checkSource, room } from '../service/procedureMediaStudio/sequence';
import { VideoTimeline } from '../service/procedureMediaStudio/VideoTimeline';
import { openVideo, disposeVideo, type Video } from '../service/procedureMediaStudio/video';
import type { SopAttachment } from '../service/procedureMediaStudio/attachments';
import type { NarrationSegment } from '../service/procedureMediaStudio/automaticSteps';
import '../service/procedureMediaStudio/timeline.css';
import { startVoice } from './narration';
import { startVoiceTake } from './voiceTake';
import { canReadAudio, recordingCanSuggest, spokenRecording } from './recordedAudio';
import { canRecordWords } from '../service/procedureMediaStudio/packDictation';
import { usePhoneVoice } from '../service/procedureMediaStudio/usePhoneVoice';
import { PhoneVoiceControl } from '../service/procedureMediaStudio/PhoneVoiceControl';
import { useWords, type Key } from './labels';

type Props = {
  draft: ProcedureContent;
  masked: boolean;
  apply: (content: ProcedureContent, at: number, items: SopAttachment[]) => void;
  back: () => void;
};
type Recording = { video: Video; file?: File; words?: NarrationSegment[]; missed: boolean };

export function Demonstration({ draft, apply, back, masked }: Props) {
  const t = useWords(),
    ui = useUiText();
  const [beeps, sound] = useState(false);
  const [speech, narrate] = useState(false);
  const [hint, tell] = useState<Key>();
  const [active, show] = useState<Active>();
  const [source, view] = useState<Recording>();
  const [error, warn] = useState('');
  const controller = useRef<AbortController | null>(null);
  const resource = useRef<HTMLVideoElement | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const canRecord =
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof MediaRecorder !== 'undefined' &&
    MediaRecorder.isTypeSupported?.(silentFormat);
  const [check, ready] = useState<{ source: Recording; language: string; available: boolean }>();
  const language = draft.language;
  const phone = usePhoneVoice(!masked, language, 'video');
  const local = hasLocalSpeech() || (!!phone.voice && canRecordWords());
  const durationMs = source ? Math.floor(source.video.duration * 1000) : 0;
  useEffect(() => {
    if (masked || !source?.file) return;
    let current = true;
    void recordingCanSuggest(source.file, language, durationMs).then((available) => {
      if (current) ready({ source, language, available });
    });
    return () => {
      current = false;
    };
  }, [source, language, masked, durationMs]);
  const checked =
    check && check.source === source && check.language === language ? check.available : undefined;
  const canRead = source?.file && canReadAudio(source.file, language, durationMs);
  const audio = checked || (canRead && phone.voice) ? source?.file : undefined;

  function reset() {
    controller.current?.abort();
    controller.current = null;
    if (resource.current) disposeVideo(resource.current);
    resource.current = null;
    ready(undefined);
    view(undefined);
    show(undefined);
    tell(undefined);
    warn('');
  }
  useLayoutEffect(() => {
    const suspend = () => {
      if (document.hidden && controller.current) reset();
    };
    document.addEventListener('visibilitychange', suspend);
    return () => {
      document.removeEventListener('visibilitychange', suspend);
      controller.current?.abort();
      if (resource.current) disposeVideo(resource.current);
    };
  }, []);

  async function prepare(file?: File) {
    if (controller.current || source || document.hidden || masked || phone.loading) return;
    const work = new AbortController();
    controller.current = work;
    const signal = work.signal;
    const useMic = local && speech && !file;
    warn('');
    show({ mode: 'video', status: file ? 'working' : 'starting' });
    type Voice = ReturnType<typeof startVoice> | ReturnType<typeof startVoiceTake>;
    let voice: Voice | undefined;
    let transcript: ReturnType<Voice['finish']> | undefined;
    try {
      const recording =
        file ??
        (await recordFile(
          signal,
          show,
          beeps,
          () => {
            if (useMic) {
              tell('mic');
              const listening = () => tell('listening');
              voice =
                phone.voice && canRecordWords()
                  ? startVoiceTake(language, signal, phone.voice, listening)
                  : startVoice(speechLanguage(language, navigator.languages), signal, listening);
            }
          },
          () => {
            transcript = voice?.finish();
            if (!signal.aborted) tell(undefined);
          },
        ));
      signal.throwIfAborted();
      checkSource(recording);
      const video = await openVideo(recording, signal);
      if (signal.aborted) return disposeVideo(video.frame);
      resource.current = video.frame;
      const phrases = await transcript;
      signal.throwIfAborted();
      const words = phrases?.segments(Math.floor(video.duration * 1000));
      view({ video, file, words, missed: !!useMic && !words?.length });
    } catch (error) {
      if (!signal.aborted) {
        if (resource.current) disposeVideo(resource.current);
        resource.current = null;
        warn(error instanceof UiFailure ? issueText(error, ui) : t('recordError'));
      }
    } finally {
      if (controller.current === work) {
        controller.current = null;
        show(undefined);
        tell(undefined);
      }
      work.abort();
    }
  }

  return (
    <section className="mobile-stack">
      <h1>{t('video')}</h1>
      {!active && (!source || canRead) && <PhoneVoiceControl phone={phone} />}
      {source ? (
        <>
          {!!source.words?.length && <p className="mobile-guide">{t('timing')}</p>}
          {source.missed && <p role="alert">{t('manual')}</p>}
          {source.file &&
            checked === false &&
            !audio &&
            (!canRead || !phone.supported || phone.failed) && <small>{t('captions')}</small>}
          {!masked && (
            <div className="lean-area mobile-timeline">
              <VideoTimeline
                video={source.video}
                draft={draft}
                apply={apply}
                name={t('video')}
                recordingAudio={!!audio}
                readNarration={
                  source.words?.length
                    ? async (signal) => {
                        signal.throwIfAborted();
                        return source.words!;
                      }
                    : audio
                      ? (signal) =>
                          spokenRecording(
                            audio,
                            language,
                            durationMs,
                            room(draft).available,
                            signal,
                            phone.voice,
                          )
                      : undefined
                }
              />
            </div>
          )}
          <button type="button" onClick={reset}>
            {t('restart')}
          </button>
        </>
      ) : (
        <>
          <p>{t('description')}</p>
          {canRecord ? (
            <section className="mobile-panel">
              {typeof AudioContext !== 'undefined' && (
                <label className="mobile-check">
                  <input
                    type="checkbox"
                    checked={beeps}
                    onChange={(e) => sound(e.target.checked)}
                  />
                  {t('cue')}
                </label>
              )}
              <label className="mobile-check">
                <input
                  type="checkbox"
                  disabled={!local}
                  checked={speech && local}
                  onChange={(e) => narrate(e.target.checked)}
                />
                {t('audio')}
              </label>
              {(local ? speech : !phone.supported || phone.failed) && (
                <small>{t(local ? 'explain' : 'manual')}</small>
              )}
              <button
                disabled={phone.loading}
                type="button"
                className="primary"
                onClick={() => void prepare()}
              >
                <CameraIcon />
                {t('recording')}
              </button>
            </section>
          ) : (
            <p>{t('noCamera')}</p>
          )}
          <button type="button" disabled={phone.loading} onClick={() => input.current?.click()}>
            <Film />
            {t('choose')}
          </button>
          <input
            hidden
            ref={input}
            type="file"
            accept="video/mp4,video/webm"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void prepare(file);
            }}
          />
        </>
      )}
      {active && <Live active={active} cancel={reset} hint={hint ? t(hint) : undefined} />}
      {error && <p role="alert">{error}</p>}
      <button type="button" onClick={back}>
        {t('cancel')}
      </button>
    </section>
  );
}
