import { useUiText } from '../interfaceLanguage';
import { UiFailure, issueText } from '../interfaceLanguage/issue';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ServiceContext } from '../generated/types.gen';
import { manualText } from './manualText';

type Props = {
  context: ServiceContext;
  encoded: string;
  title: string;
  onPageRendered?: (page: number, total: number) => void;
};

export default function WordPreview({ context, encoded, title, onPageRendered }: Props) {
  const t = useUiText();
  const [result, set] = useState<{
    encoded: string;
    context: ServiceContext;
    lines?: string[];
    error?: Error;
  }>();
  const visible = result?.encoded === encoded && result.context === context ? result : undefined;
  const sheet = useRef<HTMLElement>(null);
  useEffect(() => {
    const task = new AbortController();
    void manualText(context, encoded, task.signal).then(
      (lines) => {
        if (!task.signal.aborted) set({ context, encoded, lines });
      },
      (reason) => {
        if (!task.signal.aborted)
          set({
            context,
            encoded,
            error: reason instanceof Error ? reason : new UiFailure('Unable to show Word text.'),
          });
      },
    );
    return () => task.abort();
  }, [context, encoded]);
  useLayoutEffect(() => {
    if (visible?.lines && sheet.current?.isConnected && sheet.current.getClientRects().length)
      onPageRendered?.(1, 1);
  }, [visible, onPageRendered]);
  if (visible?.error) return <p role="alert">{issueText(visible.error, t)}</p>;
  if (!visible?.lines) return <p role="status">{t('Preparing Word text…')}</p>;
  return (
    <section className="lean-stack" aria-label={t('Word preview ·') + ' ' + title} ref={sheet}>
      <strong>{t('Word text preview')}</strong>
      <p>
        {t(
          'Check the original DOCX for images, formatting and page layout. Use a PDF when a picture or layout is essential to the work.',
        )}
      </p>
      <article
        tabIndex={0}
        style={{
          maxHeight: '45vh',
          overflow: 'auto',
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        }}
      >
        {visible.lines.map((line, i) => (
          <p key={i} dir="auto">
            {line}
          </p>
        ))}
      </article>
    </section>
  );
}
