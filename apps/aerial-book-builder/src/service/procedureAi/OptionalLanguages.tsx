import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useUiText, type UiKey } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import type { LeanOwner } from '../leanClient';
import { downloadLanguages, languagePackStatus, type LanguagePackStatus } from './pack';

function problemMessage(error: unknown): UiKey {
  const message = error instanceof Error ? error.message : String(error);
  if (message === 'translation-pack-storage')
    return 'Make room for the download on this computer or enter the translation yourself.';
  if (message === 'translation-pack-invalid')
    return 'The language files did not pass verification. Download them again or type the translation.';
  return 'The download stopped. Check the connection and try again, or type the translation.';
}

export function OptionalLanguages({
  owner,
  ready,
  onPendingChange,
}: {
  owner: LeanOwner;
  ready: () => void;
  onPendingChange?: (active: boolean) => void;
}) {
  const t = useUiText();
  const [status, setStatus] = useState<LanguagePackStatus>();
  const [problem, setProblem] = useState<UiKey>();
  const [pending, setPending] = useState(false);
  const active = useRef<AbortController | null>(null);

  useLayoutEffect(
    () => () => {
      if (active.current) {
        active.current.abort();
        active.current = null;
        onPendingChange?.(false);
      }
    },
    [owner, onPendingChange],
  );
  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    async function read() {
      const result = await languagePackStatus(owner);
      if (!current) return;
      if (result) setStatus(result);
      if (pending) timer = window.setTimeout(() => void read(), 1000);
    }
    void read();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [owner, pending]);

  async function start() {
    if (
      active.current ||
      !status?.supported ||
      status.available ||
      !owner.valid() ||
      !owner.supervise
    )
      return;
    const controller = new AbortController();
    active.current = controller;
    setProblem(undefined);
    setPending(true);
    onPendingChange?.(true);
    try {
      await downloadLanguages(owner, true, controller.signal);
      if (!controller.signal.aborted && owner.valid()) ready();
    } catch (error) {
      if (active.current === controller) {
        setProblem(
          controller.signal.aborted
            ? 'The download was canceled. Your draft has not changed.'
            : problemMessage(error),
        );
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPending(false);
        onPendingChange?.(false);
      }
    }
  }
  if (!status?.supported || !owner.valid() || !owner.supervise) return null;
  const percent = Math.floor((100 * status.completed) / status.bytes);
  return (
    <div className="lean-stack tight">
      <strong>{t('Optional offline translation · 28 languages')}</strong>
      {pending ? (
        <div className="lean-actions">
          <progress
            aria-label={t('Downloading languages')}
            max={status.bytes}
            value={status.completed}
          />
          <small role="status">
            {percent === 100
              ? t('Checking the files…')
              : t('Downloading languages') + ' · ' + percent + '%'}
          </small>
          <button type="button" onClick={() => active.current?.abort()}>
            {t('Cancel download')}
          </button>
        </div>
      ) : status.available ? (
        <div className="lean-actions">
          <small>{t('The language pack is on this device.')}</small>
          <button type="button" onClick={ready}>
            {t('Check again')}
          </button>
        </div>
      ) : (
        <>
          <small>
            {formatUi(
              t(
                'Download {size} GB to this computer from Hugging Face. Your procedures and photos stay on this device. You can also type your own translation.',
              ),
              { size: (status.bytes / 1e9).toFixed(2) },
            )}
          </small>
          <div className="lean-actions">
            <button type="button" onClick={() => void start()}>
              {t('Download language pack')}
            </button>
          </div>
        </>
      )}
      {problem && <small role="alert">{t(problem)}</small>}
    </div>
  );
}
