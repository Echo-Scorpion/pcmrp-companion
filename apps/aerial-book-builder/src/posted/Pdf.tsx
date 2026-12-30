import { useHandheld } from '../handheld/language';
import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { paintPage } from '../handheld/paintPage';
import type { PublicGuide, ReadPost } from '../service/generated/types.gen';
import { fetchGuide, noAccess, verifiedFile } from './reader';

export default function Pdf({
  guide,
  leave,
  visit,
  signal,
  keepCurrent,
}: {
  guide: PublicGuide;
  signal: AbortSignal;
  keepCurrent: (status: PublicGuide) => boolean;
  leave: (message: string) => void;
  visit: ReadPost;
}) {
  const { t } = useHandheld();
  const [page, select] = useState(1);
  const [result, set] = useState<{ url: string; pages: number }>();
  const surface = useRef<HTMLCanvasElement>(null);
  const checking = useRef(false);
  const [waiting, wait] = useState(false);
  async function download() {
    if (signal.aborted || checking.current || !result) return;
    checking.current = true;
    wait(true);
    const timer = window.setTimeout(() => {
      if (!signal.aborted) leave('The connection timed out. Try again.');
    }, 25_000);
    const cancelTimer = () => window.clearTimeout(timer);
    signal.addEventListener('abort', cancelTimer, { once: true });
    try {
      const live = await fetchGuide({ ...visit, view: 'status', revision: guide.revision }, signal);
      if (signal.aborted || document.hidden) return;
      if (live.status === 'password')
        throw new Error('The visitor password expired. Open the guide again.');
      if (!keepCurrent(live)) return;
      const link = document.createElement('a');
      link.href = result.url;
      link.download = guide.name ?? 'guide.pdf';
      link.click();
    } catch (error) {
      if (!signal.aborted) leave(error instanceof Error ? error.message : noAccess);
    } finally {
      cancelTimer();
      signal.removeEventListener('abort', cancelTimer);
      if (!signal.aborted) wait(false);
      checking.current = false;
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    let url = '';
    async function draw() {
      const bytes = await verifiedFile(guide, 'application/pdf');
      if (signal.aborted || controller.signal.aborted) return;
      url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      if (!surface.current) return;
      const pages = await paintPage(bytes, surface.current, page, controller.signal);
      if (!signal.aborted && !controller.signal.aborted) set({ url, pages });
    }
    void draw().catch(() => {
      if (!signal.aborted && !controller.signal.aborted)
        leave('The PDF could not be displayed. Open the step-by-step guide or ask the supervisor.');
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [guide, page, leave, signal]);
  function turn(value: number) {
    set(undefined);
    select(value);
  }
  return (
    <section className="pg-pdf">
      <div className="pg-pages">
        {result ? (
          <>
            <button onClick={() => turn(page - 1)} disabled={waiting || page === 1}>
              {t('Previous page')}
            </button>
            <strong>
              {t('Page')} {page} {t('of')} {result.pages}
            </strong>
            <button onClick={() => turn(page + 1)} disabled={waiting || page === result.pages}>
              {t('Next page')}
            </button>
            <button className="pg-primary" disabled={waiting} onClick={() => void download()}>
              <Download size={17} aria-hidden />
              {waiting ? t('Checking access…') : t('Download PDF')}
            </button>
          </>
        ) : (
          <span role="status">{t('Checking page…')}</span>
        )}
      </div>
      <canvas ref={surface} hidden={!result} aria-label={t('Guide page') + ' ' + page} />
      <p>{t('For accessible text and video, choose Step by step.')}</p>
    </section>
  );
}
