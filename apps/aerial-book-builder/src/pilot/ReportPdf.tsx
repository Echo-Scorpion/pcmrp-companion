import { useEffect, useRef, useState } from 'react';
import { cachedPdf, downloadPdf, openPdf, savePdf } from './artifacts';
import type { LocalPdf } from './artifacts';

export function ReportPdf({ reportId, online }: { reportId: string; online: boolean }) {
  const [local, setLocal] = useState<LocalPdf | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const working = useRef(false);
  useEffect(() => {
    let active = true;
    void cachedPdf(reportId).then(
      (value) => {
        if (active) {
          setLocal(value);
          setChecked(true);
        }
      },
      () => {
        if (active) {
          setChecked(true);
          setMessage('The retained PDF could not be verified.');
        }
      },
    );
    return () => {
      active = false;
    };
  }, [reportId]);

  async function act(action: 'download' | 'open' | 'save') {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (action === 'download') {
        setLocal(await downloadPdf(reportId));
        setMessage('PDF verified and retained on this device.');
      } else if (action === 'open') {
        await openPdf(reportId);
        setMessage('PDF sent to your local viewer.');
      } else {
        setMessage((await savePdf(reportId)) ? 'PDF saved.' : 'Save cancelled.');
      }
    } catch {
      setMessage(
        action === 'download'
          ? 'PDF could not be downloaded and verified. Try again when connected.'
          : action === 'save'
            ? 'PDF could not be saved. Choose a new PDF filename; existing files are preserved.'
            : 'PDF could not be opened or the viewer has not responded. The retained Report is preserved.',
      );
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="pilot-pdf">
      <p className="pilot-muted">
        {local
          ? `Downloaded PDF · ${local.pages} ${local.pages === 1 ? 'page' : 'pages'} · available offline`
          : checked
            ? 'Download a verified PDF to open or save it on this device.'
            : 'Checking for a downloaded PDF…'}
      </p>
      <div className="pilot-report-actions">
        {!local && (
          <button
            className="pilot-button"
            type="button"
            disabled={!online || !checked || busy}
            onClick={() => {
              void act('download');
            }}
          >
            Download PDF
          </button>
        )}
        {local && (
          <>
            <button
              className="pilot-button"
              type="button"
              disabled={busy}
              onClick={() => {
                void act('open');
              }}
            >
              Open PDF
            </button>
            <button
              className="pilot-button"
              type="button"
              disabled={busy}
              onClick={() => {
                void act('save');
              }}
            >
              Save PDF as…
            </button>
          </>
        )}
      </div>
      {message && (
        <p className="pilot-message" role="status">
          {message}
        </p>
      )}
    </div>
  );
}
