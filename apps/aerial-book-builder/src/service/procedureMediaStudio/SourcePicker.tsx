import { DocumentInput } from '../controlledMedia/DocumentInput';
import { issueText } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Camera, Mic, Monitor, Square, Video } from 'lucide-react';
import {
  CaptureError,
  photograph,
  record,
  silentFormat,
  voiceFormat,
  type Capture,
  type Shutter,
  type Source,
} from './capture';
import type { Photo } from './render';

function CameraPreview({ camera, shoot }: Shutter) {
  const t = useUiText();
  const preview = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const video = preview.current!;
    video.srcObject = camera;
    return () => {
      video.srcObject = null;
    };
  }, [camera]);
  return (
    <>
      <video
        ref={preview}
        aria-label={t('Camera preview')}
        muted
        autoPlay
        playsInline
        disablePictureInPicture
        disableRemotePlayback
        onPlaying={() => setReady(true)}
      />
      <div className="lean-line studio-recording">
        <p role="status">
          {ready ? t('Frame the work. Keep private details out of view.') : t('Opening camera…')}
        </p>
        <button
          className="lean-primary"
          type="button"
          disabled={!ready}
          onClick={() => shoot(preview.current!)}
        >
          <Camera size={16} aria-hidden /> {t('Capture photo')}
        </button>
      </div>
      <small>
        {t(
          'Review and mark up the photo before attaching it. The camera closes after two minutes.',
        )}
      </small>
    </>
  );
}

function Recording({ camera, source, stop }: Capture) {
  const t = useUiText();
  const [elapsed, setElapsed] = useState(0);
  const preview = useRef<HTMLVideoElement>(null);
  useLayoutEffect(() => {
    const view = preview.current;
    if (view && camera) view.srcObject = camera;
    const start = performance.now();
    const timer = window.setInterval(
      () => setElapsed(Math.floor((performance.now() - start) / 1000)),
      500,
    );
    return () => {
      clearInterval(timer);
      if (view) view.srcObject = null;
    };
  }, [camera]);
  return (
    <>
      {camera && (
        <video
          ref={preview}
          aria-label={t('Camera preview')}
          muted
          autoPlay
          playsInline
          disablePictureInPicture
          disableRemotePlayback
        />
      )}
      <div className="lean-line studio-recording">
        <p role="status">
          {source === 'narrated'
            ? t('Recording screen and microphone')
            : source === 'screen'
              ? t('Recording screen · No sound')
              : t('Recording camera · No sound')}
        </p>
        <span>
          {elapsed} {t('/ 59 seconds')}
        </span>
        <button className="lean-primary" type="button" onClick={stop}>
          <Square size={14} aria-hidden /> {t('Stop recording')}
        </button>
      </div>
      <small>{t('Stop to review the recording. Cancel discards it.')}</small>
    </>
  );
}

type Props = {
  open: (file: File, narrated?: boolean) => void;
  openCapture?: (file: File) => void;
  onPhoto?: (photo: Photo) => void;
  videoOnly?: boolean;
};

export default function SourcePicker({ open, openCapture, onPhoto, videoOnly = false }: Props) {
  const t = useUiText();
  const active = useRef<AbortController | null>(null);
  const [asking, setAsking] = useState('');
  const [capture, setCapture] = useState<Capture>();
  const [shutter, setShutter] = useState<Shutter>();
  const usingCamera = useRef(false);
  const [error, setError] = useState('');
  const notice = useId();
  useLayoutEffect(() => {
    const leaving = () => {
      active.current?.abort();
      setCapture(undefined);
      setShutter(undefined);
      setAsking('');
    };
    const hidden = () => {
      if (usingCamera.current && document.hidden) leaving();
    };
    window.addEventListener('pagehide', leaving);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', leaving);
      document.removeEventListener('visibilitychange', hidden);
      active.current?.abort();
    };
  }, []);

  async function begin(source: Source | 'photo') {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    usingCamera.current = source === 'camera' || source === 'photo';
    setAsking(
      usingCamera.current ? t('Waiting for camera permission…') : t('Choose the window to share…'),
    );
    setError('');
    try {
      if (source === 'photo') {
        const photo = await photograph(controller.signal, setShutter);
        if (!controller.signal.aborted) onPhoto?.(photo);
        return;
      }
      const file = await record(source, controller.signal, setCapture, () =>
        setAsking(
          t('Screen selected. Allow microphone access to begin, or cancel to stop sharing.'),
        ),
      );
      if (!controller.signal.aborted) open(file, source === 'narrated');
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof CaptureError
            ? issueText(reason, t)
            : t('Recording did not finish. Try again.'),
        );
    } finally {
      active.current = null;
      usingCamera.current = false;
      if (!controller.signal.aborted) {
        setAsking('');
        setCapture(undefined);
        setShutter(undefined);
      }
    }
  }
  if (shutter) return <CameraPreview {...shutter} />;
  if (capture) return <Recording {...capture} />;
  if (asking) return <p role="status">{asking}</p>;
  const supported =
    typeof MediaRecorder !== 'undefined' &&
    typeof MediaRecorder.isTypeSupported === 'function' &&
    MediaRecorder.isTypeSupported(silentFormat);
  const screen =
    !videoOnly && supported && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
  const photo = typeof navigator.mediaDevices?.getUserMedia === 'function';
  const camera = supported && photo;
  const narration = screen && camera && MediaRecorder.isTypeSupported(voiceFormat);
  return (
    <>
      {!videoOnly && (
        <p>{t('Only the copy you attach goes to the procedure. Your original stays unchanged.')}</p>
      )}
      <DocumentInput
        label={videoOnly ? t('Local demonstration') : t('Local file')}
        accept={videoOnly ? 'video/webm,video/mp4' : 'image/jpeg,image/png,video/webm,video/mp4'}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) open(file);
        }}
      />
      {videoOnly && openCapture && (
        <>
          <label>
            {t('Import Companion capture')}
            <input
              type="file"
              accept=".pcmrpcap"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) openCapture(file);
              }}
            />
          </label>
          <small>
            {t(
              'In Chrome or Edge, open the optional Companion Capture extension. Record a tab or window, mark each step and choose Save for Companion. Open the .pcmrpcap file here to review pictures and instructions.',
            )}
          </small>
        </>
      )}
      {!videoOnly && (
        <small>
          {t(
            'Choose a JPEG, PNG, MP4 or WebM. You can mark a photo, take a frame or trim a silent clip.',
          )}
        </small>
      )}

      {(screen || camera || (onPhoto && photo)) && (
        <>
          <div className="lean-actions">
            {onPhoto && photo && (
              <button type="button" onClick={() => void begin('photo')}>
                <Camera size={16} aria-hidden />
                {t('Take a photo')}
              </button>
            )}
            {camera && (
              <button type="button" onClick={() => void begin('camera')}>
                <Video size={16} aria-hidden />
                {t('Record camera')}
              </button>
            )}
            {screen && (
              <button type="button" onClick={() => void begin('screen')}>
                <Monitor size={16} aria-hidden />
                {t('Record screen')}
              </button>
            )}
          </div>
          {(camera || screen) && (
            <small>
              {t('These buttons record without sound. All recordings stop after 59 seconds.')}
            </small>
          )}
        </>
      )}
      {!camera && (
        <small>
          {photo
            ? t('This device cannot record a video here.')
            : t('Direct camera access is unavailable.')}{' '}
          {t('Choose a file from your device instead.')}
        </small>
      )}
      {narration ? (
        <div className="studio-voice">
          <button type="button" aria-describedby={notice} onClick={() => void begin('narrated')}>
            <Mic size={16} aria-hidden /> {t('Narrate my screen')}
          </button>
          <small id={notice}>
            {t(
              'Uses your microphone for this recording only. Choose one window and speak after recording starts. Computer audio stays off. Keep others’ voices and private details out of the recording.',
            )}
          </small>
        </div>
      ) : (
        screen && (
          <small>{t('This device cannot record narration. Screen recording is silent.')}</small>
        )
      )}
      {error && (
        <p className="lean-problem" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
