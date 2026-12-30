import { formatUi } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { X } from 'lucide-react';
import type { useStillSuggestions } from './useStillSuggestions';

type Props = {
  model: ReturnType<typeof useStillSuggestions>;
  disabled: boolean;
  preview: (at: number) => void;
};

export function StillSuggestions({ model, disabled, preview }: Props) {
  const t = useUiText();
  const { limit, busy, message, items, selected, find, stop, dismiss } = model;
  if (limit) return <small>{limit}</small>;
  if (busy)
    return (
      <div className="lean-actions">
        <button type="button" onClick={stop}>
          {t('Stop search')}
        </button>
        <span role="status">{busy}</span>
      </div>
    );
  if (!items.length)
    return (
      <div className="lean-actions video-find">
        <button type="button" disabled={disabled} onClick={() => void find()}>
          {t('Find stills')}
        </button>
        <small role="status">
          {message ||
            t(
              'Look for steady pictures around scene changes on this device. You choose the frames and write each step.',
            )}
        </small>
      </div>
    );
  return (
    <section className="lean-stack tight">
      <div className="lean-actions video-find">
        <small role="status">
          {t(
            'Pick a picture to preview it. Adjust Frame seconds, enter the approved step name and choose Review step. You can reorder reviewed steps below.',
          )}
        </small>
        <button type="button" className="lean-link" disabled={disabled} onClick={() => dismiss()}>
          {t('Clear suggestions')}
        </button>
      </div>
      <ol className="video-suggestions" aria-label={t('Suggested stills')}>
        {items.map(({ at, preview: image }) => {
          const seconds = (at / 1000).toFixed(3);
          return (
            <li key={at}>
              <button
                type="button"
                disabled={disabled}
                aria-label={formatUi(t('Preview still at {seconds} seconds'), { seconds })}
                aria-pressed={at === selected}
                onClick={() => preview(at)}
              >
                <img src={image} alt="" />
                {seconds} s
              </button>
              <button
                type="button"
                disabled={disabled}
                title={t('Remove suggestion')}
                aria-label={formatUi(t('Remove suggestion at {seconds} seconds'), { seconds })}
                onClick={() => dismiss(at)}
              >
                <X size={15} aria-hidden />
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
