import { useState } from 'react';
import { useUiText } from '../interfaceLanguage';
import type { Video } from './video';
import { areaMask, type Mask } from './areaMask';

const labels = ['Left edge (%)', 'Top edge (%)', 'Right edge (%)', 'Bottom edge (%)'] as const;
export function VideoRedactions({
  video,
  masks,
  change,
}: {
  video: Video;
  masks: Mask[];
  change: (marks: Mask[]) => void;
}) {
  const t = useUiText();
  const [values, set] = useState(['0', '0', '25', '25']);
  const mask = areaMask(video.width, video.height, values);
  return (
    <details className="lean-stack tight">
      <summary>
        {t('Remove private details')} · {masks.length}
      </summary>
      <small>
        {t(
          'Choose the four edges of a box. It stays fixed on this step’s picture and every frame of its silent clip. Check moving details. The original video is unchanged.',
        )}
      </small>
      <div className="lean-toolbar">
        {labels.map((key, i) => (
          <label key={key}>
            {t(key)}
            <input
              type="number"
              min={0}
              max={100}
              step="any"
              value={values[i]}
              onChange={(e) => set(values.map((v, n) => (i === n ? e.target.value : v)))}
            />
          </label>
        ))}
      </div>
      {!mask && (
        <p role="alert">
          {t('Enter edges between 0 and 100. Right must follow left, and bottom must follow top.')}
        </p>
      )}
      <div className="lean-actions">
        <button
          type="button"
          disabled={!mask || masks.length >= 20}
          onClick={() => mask && change([...masks, mask])}
        >
          {t('Black out area')}
        </button>
        <button type="button" disabled={!masks.length} onClick={() => change(masks.slice(0, -1))}>
          {t('Undo last redaction')}
        </button>
        <span role="status">
          {t('Areas hidden')} · {masks.length} / 20
        </span>
      </div>
    </details>
  );
}
