import { Camera, Mic, Square, Video, Images, Volume2, VolumeX } from 'lucide-react';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  readAttachments,
  digest,
  type SopAttachment,
} from '../service/procedureMediaStudio/attachments';
import { photograph, silentFormat } from '../service/procedureMediaStudio/capture';
import { imageFile } from '../service/procedureMediaStudio/render';
import {
  hasLocalSpeech,
  dictate,
  speechLanguage,
} from '../service/procedureMediaStudio/localSpeech';
import { useLabel, type Label } from './labels';
import { recordFile, type Mode, type Active } from './recordFile';
import { supportsPhoneVoice } from '../service/procedureMediaStudio/phoneVoice';

const PhoneDictation = lazy(() => import('./PhoneDictation'));

type Props = {
  language: string;
  photosOnly?: boolean;
  spaces: number;
  canDictate: boolean;
  onWords: (text: string) => void;
  onFiles: (files: SopAttachment[]) => void;
  warn: (reason: Label | null) => void;
};

export function Live({
  active,
  cancel,
  hint,
}: {
  active: Active;
  cancel: () => void;
  hint?: string;
}) {
  const t = useLabel();
  const dialog = useRef<HTMLDialogElement>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const stop = useRef<HTMLButtonElement>(null);
  const [ready, setReady] = useState(false);
  const [seconds, count] = useState(0);
  useLayoutEffect(() => {
    if (active.status === 'recording') stop.current?.focus();
  }, [active.status]);
  useLayoutEffect(() => {
    const overlay = dialog.current!;
    overlay.showModal();
    return () => overlay.close();
  }, []);
  useLayoutEffect(() => {
    const video = preview.current;
    if (!video || !active.camera) return;
    video.srcObject = active.camera;
    return () => {
      video.srcObject = null;
    };
  }, [active.camera]);
  useEffect(() => {
    if (active.status !== 'recording') return;
    const start = performance.now();
    const timer = window.setInterval(
      () => count(Math.min(59, Math.floor((performance.now() - start) / 1000))),
      500,
    );
    return () => clearInterval(timer);
  }, [active.status]);
  return (
    <dialog
      ref={dialog}
      aria-label={t(active.mode === 'speech' ? 'dictate' : active.mode)}
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <strong role="status">
        {t(active.status)}
        {active.status === 'countdown' && ' ' + active.remaining}
        {active.status === 'recording' && ' · ' + seconds + ' / 59 s'}
      </strong>
      {hint && <small aria-live="polite">{hint}</small>}
      {active.camera && (
        <video
          ref={preview}
          aria-label={t('preview')}
          muted
          autoPlay
          playsInline
          disablePictureInPicture
          disableRemotePlayback
          onPlaying={active.prepared}
          onLoadedData={() => setReady(true)}
        />
      )}
      {active.shoot && (
        <button
          type="button"
          className="primary"
          disabled={!ready}
          onClick={() => active.shoot?.(preview.current!)}
        >
          <Camera aria-hidden />
          {t('shutter')}
        </button>
      )}
      {active.stop && (
        <button ref={stop} type="button" className="primary" onClick={active.stop}>
          <Square aria-hidden />
          {t(active.mode === 'speech' ? 'done' : 'stop')}
        </button>
      )}
      <button type="button" onClick={cancel}>
        {t('cancel')}
      </button>
    </dialog>
  );
}

export function CaptureTools({
  language,
  spaces,
  canDictate,
  onWords,
  onFiles,
  warn,
  photosOnly,
}: Props) {
  const t = useLabel();
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [active, update] = useState<Active | null>(null);
  const [beeps, setBeeps] = useState(false);
  const recorder =
    typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(silentFormat);
  const speech = hasLocalSpeech();
  const [unavailable, setUnavailable] = useState(false);
  const reviewOnPhone = canDictate && (!speech || unavailable) && supportsPhoneVoice(language);
  function cancel() {
    pending.current?.abort();
    pending.current = null;
    update(null);
  }
  useLayoutEffect(() => {
    function hidden() {
      if (document.hidden) cancel();
    }
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', cancel);
    return () => {
      pending.current?.abort();
      window.removeEventListener('pagehide', cancel);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, []);

  async function begin(mode: Mode, selection: File[] = []) {
    if (pending.current || document.hidden) return;
    warn(null);
    if (selection.length > spaces) return warn('limit');
    if (photosOnly && selection.some((file) => !['image/png', 'image/jpeg'].includes(file.type)))
      return warn('photoOnly');
    update({ mode, status: mode === 'files' ? 'working' : 'starting' });
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    try {
      if (mode === 'speech') {
        const locale = speechLanguage(language, navigator.languages);
        const text = await dictate(locale, signal, (stop) =>
          update({ mode, status: 'listening', stop }),
        );
        signal.throwIfAborted();
        onWords(text);
        return;
      }
      if (mode === 'camera') {
        const photo = await photograph(signal, (shutter) =>
          update({ mode, status: 'camera', ...shutter }),
        );
        update({ mode, status: 'working' });
        const file = await imageFile(photo, [], signal);
        const sha256 = await digest(file);
        signal.throwIfAborted();
        onFiles([
          {
            file,
            media: {
              sha256,
              mime: file.type === 'image/png' ? 'image/png' : 'image/jpeg',
              size: file.size,
              role: 'show',
              alt: '',
            },
          },
        ]);
        return;
      }
      if (mode === 'video') selection = [await recordFile(signal, update, beeps)];
      const files = await readAttachments(selection, signal, spaces);
      signal.throwIfAborted();
      // Require deliberate captions. Phone gallery filenames can contain names or device information.
      onFiles(files.map(({ file, media }) => ({ file, media: { ...media, alt: '' } })));
    } catch {
      if (mode === 'speech' && !signal.aborted) setUnavailable(true);
      if (!signal.aborted)
        warn(mode === 'speech' ? 'speech' : mode === 'files' ? 'file' : 'unavailable');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        update(null);
      }
    }
  }

  return (
    <>
      {reviewOnPhone && (
        <Suspense fallback={<small>{t('local')}</small>}>
          <PhoneDictation language={language} onWords={onWords} />
        </Suspense>
      )}
      {speech && canDictate && !reviewOnPhone && (
        <button type="button" onClick={() => void begin('speech')}>
          <Mic aria-hidden />
          {t('dictate')}
        </button>
      )}
      {canDictate && <small>{t(speech || reviewOnPhone ? 'local' : 'type')}</small>}
      {spaces > 0 && (
        <>
          <div className="tools">
            <button type="button" onClick={() => void begin('camera')}>
              <Camera aria-hidden />
              {t('camera')}
            </button>
            {recorder && (
              <button type="button" onClick={() => void begin('video')}>
                <Video aria-hidden />
                {t('video')}
              </button>
            )}
            <button type="button" onClick={() => input.current?.click()}>
              <Images aria-hidden />
              {t(photosOnly ? 'photos' : 'files')}
            </button>
          </div>
          {recorder && typeof AudioContext !== 'undefined' && (
            <button type="button" aria-pressed={beeps} onClick={() => setBeeps((on) => !on)}>
              {beeps ? <Volume2 aria-hidden /> : <VolumeX aria-hidden />}
              {t('cues')}
            </button>
          )}
          <input
            hidden
            ref={input}
            type="file"
            multiple
            accept={
              photosOnly ? 'image/png,image/jpeg' : 'image/png,image/jpeg,video/mp4,video/webm'
            }
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              if (files.length) void begin('files', files);
            }}
          />
          <small>
            {t(recorder ? 'silent' : 'selectInstead')}. {t('constraints')}
          </small>
        </>
      )}
      {active && <Live active={active} cancel={cancel} />}
    </>
  );
}
