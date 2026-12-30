import { useUiText } from '../interfaceLanguage';
import { useLayoutEffect, useRef, useState } from 'react';
import { disposeVideo } from './video';

type Props = {
  file: File;
  attach: () => void;
  edit: () => void;
  discard: () => void;
};

export default function NarrationReview({ file, attach, edit, discard }: Props) {
  const t = useUiText();
  const player = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  useLayoutEffect(() => {
    const video = player.current!;
    video.src = URL.createObjectURL(file);
    return () => disposeVideo(video);
  }, [file]);
  return (
    <>
      <h3>{t('Review the screen and microphone recording')}</h3>
      <p>
        {t(
          'Play the whole recording and listen for private details or other voices. Anyone who can view this step can hear the narration. Nothing is attached yet.',
        )}
      </p>
      <video
        ref={player}
        controls
        playsInline
        disablePictureInPicture
        disableRemotePlayback
        aria-label={t('Review recording with narration')}
        onLoadedData={({ currentTarget: video }) =>
          setState(
            video.videoWidth && video.duration > 0 && video.duration < 60 ? 'ready' : 'failed',
          )
        }
        onError={() => setState('failed')}
      />
      {state === 'failed' && (
        <p role="alert" className="lean-problem">
          {t('The full recording could not be played. Discard it and try another take.')}
        </p>
      )}
      <p>
        <strong>{t('Attach with narration')}</strong>{' '}
        {t(
          'keeps the entire recording. Trimming or marking the video removes the narration. A still frame is also silent.',
        )}
      </p>
      <div className="lean-actions">
        <button
          type="button"
          className="lean-primary"
          disabled={state !== 'ready'}
          onClick={() => {
            player.current?.pause();
            attach();
          }}
        >
          {t('Attach with narration')}
        </button>
        <button type="button" onClick={edit}>
          {t('Edit a silent copy')}
        </button>
        <button type="button" onClick={discard}>
          {t('Discard recording')}
        </button>
      </div>
    </>
  );
}
