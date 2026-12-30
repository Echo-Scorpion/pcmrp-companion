import { useLayoutEffect, useRef, useState } from 'react';
import { Download, MonitorPlay } from 'lucide-react';
import { sidecarCall } from '../../hooks/useSidecar';
import { useUiText } from '../interfaceLanguage';
import type { LeanOwner } from '../leanClient';

type Edition = 'standard' | 'guided';
type Outcome = 'saved' | 'cancelled' | 'failed';

export function BrowserRecorder({ owner }: { owner: LeanOwner }) {
  const t = useUiText();
  const ticket = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  const { instance_id, actor_sid } = owner.context;
  useLayoutEffect(() => {
    setOutcome(undefined);
    setBusy(false);
    return () => {
      ticket.current?.abort();
      ticket.current = null;
    };
  }, [instance_id, actor_sid, owner.supervise]);
  if (!owner.supervise) return null;

  async function save(edition: Edition) {
    if (ticket.current || !owner.valid()) return;
    const controller = new AbortController();
    ticket.current = controller;
    setBusy(true);
    setOutcome(undefined);
    try {
      const result = await sidecarCall<{ saved: boolean }>('service.procedure.capture-package', {
        expected_context: owner.context,
        edition,
      });
      if (controller.signal.aborted || !owner.valid()) return;
      if (typeof result?.saved !== 'boolean') throw Error();
      setOutcome(result.saved ? 'saved' : 'cancelled');
    } catch {
      if (!controller.signal.aborted && owner.valid()) setOutcome('failed');
    } finally {
      if (!controller.signal.aborted) {
        ticket.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <details className="video-recorder">
      <summary>
        <MonitorPlay size={16} aria-hidden />
        {t('Get the browser recorder')}
      </summary>
      <div className="video-releases">
        <div>
          <p>{t('Record a tab, a window or an entire screen. Choose whether to add narration.')}</p>
          <button type="button" disabled={busy} onClick={() => void save('standard')}>
            <Download size={15} aria-hidden />
            {t('Save standard ZIP')}
          </button>
        </div>
        <div>
          <p>
            {t(
              'Turn clicks on one practice tab into suggested steps. Requires access to that tab.',
            )}
          </p>
          <button type="button" disabled={busy} onClick={() => void save('guided')}>
            <Download size={15} aria-hidden />
            {t('Save guided ZIP')}
          </button>
        </div>
      </div>
      <small>
        {t(
          'Give the ZIP to your browser administrator for review. Saving it does not install anything.',
        )}
      </small>
      {busy && <p role="status">{t('Preparing recorder…')}</p>}
      {outcome === 'saved' && <p role="status">{t('ZIP saved for review.')}</p>}
      {outcome === 'cancelled' && <p role="status">{t('No file saved.')}</p>}
      {outcome === 'failed' && (
        <p role="alert" className="lean-problem">
          {t('Check your access and choose a new ZIP name.')}
        </p>
      )}
    </details>
  );
}
