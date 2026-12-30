import { useEffect, useEffectEvent, useState } from 'react';
import { BinderChecks } from './BinderChecks';
import { binderTarget } from './binderReview';
import type { BookOriginalView } from './generated/types.gen';
import {
  printRoot,
  readPrintRecord,
  type PrintDestination,
  type PrintEvidence,
} from './printRecovery';
import type { ReportSelection } from './reportFiles';
import { spoolMessage } from './reportPrintText';

type Props = {
  target: PrintDestination;
  original?: () => ReportSelection;
  bookPages?: BookOriginalView[];
};
type Loaded = { evidence: PrintEvidence; selection: ReportSelection };

export function PrintRecordEvidence({ evidence }: { evidence: PrintEvidence }) {
  if (evidence.kind === 'report') {
    const { receipt } = evidence;
    const labels = {
      submitted: 'Submitted to Windows',
      not_submitted: 'Not submitted',
      uncertain: 'Submission uncertain',
    };
    return (
      <>
        <strong>
          {labels[receipt.state]} · Submission {receipt.request.submission_id.slice(-8)}
        </strong>
        <p>
          {receipt.request.printer_name} · {receipt.request.copies}{' '}
          {receipt.request.copies === 1 ? 'copy' : 'copies'} ·{' '}
          {new Date(receipt.observed_at * 1000).toLocaleString()}
        </p>
        <p>
          {receipt.spool_job_id !== null && <>Windows job {receipt.spool_job_id} · </>}
          {spoolMessage(receipt.spool)}
          {receipt.cleanup_failed && ' Windows cleanup is uncertain.'}
        </p>
      </>
    );
  }
  const { group } = evidence;
  return (
    <>
      <strong>
        Group {group.ordinal} · {group.group_id.slice(-8)} · Revision {group.revision}
      </strong>
      <p>
        {group.admitted ? (
          <>
            {group.attempted} of {group.packet_count} attempted · {group.submitted} submitted ·{' '}
            {group.uncertain} uncertain · {group.packet_count - group.attempted} unstarted
          </>
        ) : (
          'Group admission is incomplete.'
        )}
      </p>
    </>
  );
}

function OriginalRecord({ target, original, bookPages, retry }: Props & { retry: () => void }) {
  const [result, setResult] = useState<Loaded | 'missing' | 'failed'>();
  const read = useEffectEvent(async (signal: AbortSignal): Promise<Loaded | 'missing'> => {
    const selection = printRoot(target, original?.() ?? null, window.localStorage);
    if (!selection) return 'missing';
    return { selection, evidence: await readPrintRecord(target, selection, signal) };
  });
  useEffect(() => {
    const task = new AbortController();
    const timeout = setTimeout(() => {
      task.abort();
      setResult('failed');
    }, 12000);
    void read(task.signal)
      .then(
        (value) => {
          if (!task.signal.aborted) setResult(value);
        },
        () => {
          if (!task.signal.aborted) setResult('failed');
        },
      )
      .finally(() => clearTimeout(timeout));
    return () => {
      clearTimeout(timeout);
      task.abort();
    };
  }, []);
  if (!result) return <p role="status">Checking this print record…</p>;
  if (result === 'missing' || result === 'failed')
    return (
      <>
        {result === 'missing' ? (
          <p role="status">Open the saved job on the original device to check this print record.</p>
        ) : (
          <p role="alert">
            Could not verify this print record on this device. Check the original print history
            before sending another copy.
          </p>
        )}
        <button className="settings-button" type="button" onClick={retry}>
          Check this print record
        </button>
      </>
    );
  const { evidence, selection } = result;
  const pages =
    evidence.kind === 'report'
      ? [{ name: 'Report', pages: selection.artifact.page_count }]
      : evidence.kind === 'individual'
        ? evidence.pages
        : evidence.group.admitted && bookPages?.length === evidence.group.packet_count
          ? bookPages.map((row) => ({
              name: row.section_names.join(', '),
              pages: row.artifact.page_count,
            }))
          : [];
  return (
    <>
      <PrintRecordEvidence evidence={evidence} />
      <p>Check the physical output before sending another copy.</p>
      {pages.length > 0 && (
        <BinderChecks
          online
          target={binderTarget(evidence.kind, selection, target.print.device, target.print.id)}
          pages={pages}
          replaces={
            evidence.kind === 'report'
              ? evidence.receipt.request.replaces
              : evidence.kind === 'individual'
                ? evidence.replaces
                : null
          }
        />
      )}
    </>
  );
}

export function RecoveredPrint(props: Props) {
  const [attempt, setAttempt] = useState(0);
  const { target, original } = props;
  const identity = JSON.stringify([target, !!original, attempt]);
  return (
    <section className="recovered-print" aria-label="Original print record">
      <OriginalRecord key={identity} {...props} retry={() => setAttempt((n) => n + 1)} />
    </section>
  );
}
