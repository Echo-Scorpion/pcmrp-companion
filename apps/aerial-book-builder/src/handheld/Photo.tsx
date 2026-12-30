import { useRef, useState } from 'react';
import { Expand, X } from 'lucide-react';
import { useHandheld } from './language';
import './photo.css';

// The source stays in the parent lesson or visitor session. Closing it removes this dialog too.
export function Photo({
  caption,
  src,
  retry,
}: {
  caption: string;
  src: string;
  retry?: () => void;
}) {
  const { t } = useHandheld();
  const preview = useRef<HTMLDialogElement>(null);
  const [broken, problem] = useState(false);
  if (broken)
    return (
      <p role="alert">{t('The photograph cannot be displayed. Stop and ask the supervisor.')}</p>
    );
  return (
    <>
      <button
        type="button"
        className="pg-photo"
        aria-label={t('Enlarge') + ' ' + caption}
        onClick={() => preview.current?.showModal()}
      >
        <img src={src} alt={caption} onError={() => (retry ? retry() : problem(true))} />
        <span>
          <Expand aria-hidden size={16} />
          {t('Enlarge')}
        </span>
      </button>
      <dialog ref={preview} className="pg-image" aria-label={t('Large photograph')}>
        <button
          type="button"
          aria-label={t('Close photograph')}
          onClick={() => preview.current?.close()}
        >
          <X size={17} aria-hidden />
          {t('Close')}
        </button>
        <div className="pg-photo-view">
          <img src={src} alt={caption} />
        </div>
        <p>{caption}</p>
      </dialog>
    </>
  );
}
