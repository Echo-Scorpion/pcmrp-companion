import { useEffect, useRef, useState } from 'react';
import { useHandheld } from '../../handheld/language';
import { paintPage } from '../../handheld/paintPage';

export default function Pages({ bytes }: { bytes: Uint8Array<ArrayBuffer> }) {
  const { t } = useHandheld();
  const [number, turn] = useState(1);
  const [pages, ready] = useState<number>();
  const [wide, zoom] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const active = new AbortController();
    const el = canvas.current;
    if (el)
      void paintPage(bytes, el, number, active.signal)
        .then((count) => {
          if (!active.signal.aborted) ready(count);
        })
        .catch(() => {
          if (!active.signal.aborted) ready(0);
        });
    return () => active.abort();
  }, [number, bytes]);
  function move(value: number) {
    ready(undefined);
    turn(value);
    scroll.current?.scrollTo(0, 0);
  }
  if (pages === 0)
    return (
      <p role="alert">
        {t(
          'This file cannot be previewed here. Open the approved original with your supervisor before working.',
        )}
      </p>
    );
  return (
    <section aria-label={t('Approved document')}>
      <div className="staff-page-controls">
        <button disabled={!pages || number === 1} onClick={() => move(number - 1)}>
          {t('Previous page')}
        </button>
        <span role="status">
          {pages ? (
            <>
              {t('Page')} {number} {t('of')} {pages}
            </>
          ) : (
            t('Checking page…')
          )}
        </span>
        <button disabled={!pages || number >= pages} onClick={() => move(number + 1)}>
          {t('Next page')}
        </button>
        <button aria-pressed={wide} disabled={!pages} onClick={() => zoom(!wide)}>
          {wide ? t('Fit width') : t('Enlarge page')}
        </button>
      </div>
      <div className="staff-page-surface" ref={scroll} tabIndex={0}>
        <canvas
          key={number}
          ref={canvas}
          hidden={!pages}
          className={wide ? 'larger' : ''}
          aria-label={t('Guide page') + ' ' + number}
        />
      </div>
    </section>
  );
}
