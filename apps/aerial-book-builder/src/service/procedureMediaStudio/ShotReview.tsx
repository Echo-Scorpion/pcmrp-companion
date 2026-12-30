import { formatUi } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { ArrowDown, ArrowUp, Pencil, Trash2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { PreviewShot } from './captureStep';

function Clip({ file }: { file: Blob }) {
  const ref = useRef<HTMLVideoElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const url = URL.createObjectURL(file);
    el.src = url;
    return () => {
      el.removeAttribute('src');
      el.load();
      URL.revokeObjectURL(url);
    };
  }, [file]);
  return <video ref={ref} controls muted playsInline disableRemotePlayback />;
}

function Enlarged({ shot, close }: { shot: PreviewShot; close: () => void }) {
  const t = useUiText();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={shot.title}
      className="video-enlarged"
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <div className="lean-line">
        <strong dir="auto">{shot.title}</strong>
        <button type="button" onClick={close}>
          {t('Close frame')}
        </button>
      </div>
      <img src={shot.preview} alt={shot.title} />
    </dialog>
  );
}

function Still({ shot, n }: { shot: PreviewShot; n: number }) {
  const t = useUiText();
  const [expanded, show] = useState(false);
  return (
    <>
      <button
        type="button"
        className="video-thumb"
        aria-label={t('Enlarge frame') + ' ' + n}
        aria-haspopup="dialog"
        title={t('Enlarge frame')}
        onClick={() => show(true)}
      >
        <img src={shot.preview} alt={shot.title} loading="lazy" />
      </button>
      {expanded && <Enlarged shot={shot} close={() => show(false)} />}
    </>
  );
}

type Props = {
  shots: PreviewShot[];
  edit: (i: number) => void;
  change: (shots: PreviewShot[]) => void;
  locked: boolean;
};

export function ShotReview({ shots, edit, change, locked }: Props) {
  const t = useUiText();
  const [view, watch] = useState<number>();
  function move(from: number, to: number) {
    watch(undefined);
    const next = shots.slice();
    const [shot] = next.splice(from, 1);
    if (to >= 0) next.splice(to, 0, shot);
    change(next);
  }
  return (
    <ol className="video-review" aria-label={t('Step previews')}>
      {shots.map((shot, i) => {
        const n = i + 1;
        return (
          <li key={i}>
            <Still shot={shot} n={n} />
            <div className="lean-stack tight">
              <strong>
                {n}. <bdi>{shot.title}</bdi>
              </strong>
              {shot.instruction && <bdi className="video-instruction">{shot.instruction}</bdi>}
              <small>
                {t('Frame')} {(shot.frame / 1000).toFixed(3)} s
                {shot.timing &&
                  !shot.range &&
                  ' · ' +
                    t('Mark') +
                    ' ' +
                    (shot.timing.from / 1000).toFixed(3) +
                    '–' +
                    (shot.timing.to / 1000).toFixed(3) +
                    ' s'}
                {shot.range &&
                  ' · ' +
                    t('Clip') +
                    ' ' +
                    (shot.range.from / 1000).toFixed(3) +
                    '–' +
                    (shot.range.to / 1000).toFixed(3) +
                    ' s'}
              </small>
              <div className="lean-actions">
                <button
                  type="button"
                  disabled={locked}
                  aria-label={t('Edit step') + ' ' + n}
                  onClick={() => {
                    watch(undefined);
                    edit(i);
                  }}
                >
                  <Pencil size={14} />
                  {t('Edit')}
                </button>
                <button
                  type="button"
                  disabled={locked || !i}
                  title={t('Move earlier')}
                  aria-label={formatUi(t('Move step {step} earlier'), { step: n })}
                  onClick={() => move(i, i - 1)}
                >
                  <ArrowUp size={15} />
                </button>
                <button
                  type="button"
                  disabled={locked || i === shots.length - 1}
                  title={t('Move later')}
                  aria-label={formatUi(t('Move step {step} later'), { step: n })}
                  onClick={() => move(i, i + 1)}
                >
                  <ArrowDown size={15} />
                </button>
                <button
                  type="button"
                  disabled={locked}
                  title={t('Remove')}
                  aria-label={t('Remove step') + ' ' + n}
                  onClick={() => move(i, -1)}
                >
                  <Trash2 size={15} />
                </button>
              </div>
              {shot.clip && (
                <button
                  className="lean-link"
                  type="button"
                  aria-expanded={view === i}
                  onClick={() => watch(view === i ? undefined : i)}
                >
                  {view === i ? t('Hide clip') : t('Watch clip')} {n}
                </button>
              )}
            </div>
            {shot.clip && view === i && <Clip file={shot.clip.file} />}
          </li>
        );
      })}
    </ol>
  );
}
