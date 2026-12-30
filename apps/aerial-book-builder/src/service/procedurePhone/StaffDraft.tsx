import { useEffect, useState } from 'react';
import { useWords } from '../../procedureMobile/labels';
import type { SopReviewers } from '../generated/types.gen';
import { LeanQr } from '../LeanShared';
import { verifyPrintedCode } from '../procedureFeedback/paper';
import './staffDraft.css';

export function StaffDraft({ view }: { view: SopReviewers }) {
  const t = useWords();
  const [open, show] = useState(false);
  const [verified, settle] = useState<{ view: SopReviewers; valid: boolean }>();
  const { mobile_url: url, mobile_grid: grid } = view;
  useEffect(() => {
    if (!open || !url || !grid) return;
    let current = true;
    async function check(address: string, code: string[]) {
      try {
        if (
          address.length > 139 ||
          !/^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?\/capture\/#procedure$/.test(address) ||
          new URL(address).href !== address
        )
          throw Error();
        await verifyPrintedCode(address, code);
        if (current) settle({ view, valid: true });
      } catch {
        if (current) settle({ view, valid: false });
      }
    }
    void check(url, grid);
    return () => {
      current = false;
    };
  }, [view, open, url, grid]);
  if (!url || !grid) return null;
  return (
    <details className="lean-panel" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>{t('launch')}</summary>
      {open && (
        <div className="lean-stack mobile-draft-qr">
          <p>{t('scan')}</p>
          {verified?.view !== view ? (
            <small role="status">{t('checking')}</small>
          ) : verified.valid ? (
            <>
              <LeanQr grid={grid} label={t('launch')} />
              <code>{url}</code>
            </>
          ) : (
            <p role="alert">{t('unavailable')}</p>
          )}
        </div>
      )}
    </details>
  );
}
