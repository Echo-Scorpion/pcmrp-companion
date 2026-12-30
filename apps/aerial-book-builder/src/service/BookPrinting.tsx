import { RecoveryHelp } from './guides/PageHelp';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { Printer } from 'lucide-react';
import { bookPrintOptions } from './bookPrintOptions';
import BookPrintRecovery, { type RecoveryState } from './BookPrintRecovery';
import { BinderChecks } from './BinderChecks';
import { binderTarget } from './binderReview';
import { observePrintGroup } from './printFollowUp';
import { sidecarCall } from '../hooks/useSidecar';
import { record } from '../lib/remoteProtocol';
import type { BookOriginalView } from './generated/types.gen';
import {
  groupRequestKey,
  readGroupHistory,
  validGroupRequest,
  type PrintGroupRequest,
  type PrintGroupStatus,
} from './individualPrintProtocol';
import { selectionKey } from './reportPrintProtocol';
import { usePrintFormPreferences, validCopies } from './workstationPrintPreferences';
import { usePrintOutputCheck } from './usePrinterChecks';
import { useSessionWork } from './sessionWork';
import { PrintOutputCheck } from './PrinterCheck';
import type { ReportSelection } from './reportFiles';

type BookPrintStatus = PrintGroupStatus & { remaining_cancelled: boolean };
const button = 'book-btn';

function bookStatus(
  value: unknown,
  selection: ReportSelection,
  originals: BookOriginalView[],
  id: string,
  expected?: PrintGroupRequest | null,
): BookPrintStatus {
  if (
    !record(value) ||
    !validGroupRequest(value.request) ||
    value.request.group_id !== id ||
    selectionKey(value.request.selection) !== selectionKey(selection) ||
    value.version !== 1 ||
    !Number.isSafeInteger(value.revision) ||
    Number(value.revision) < 1 ||
    typeof value.remaining_cancelled !== 'boolean' ||
    typeof value.admitted !== 'boolean' ||
    !Array.isArray(value.packets) ||
    value.packets.length !== (value.admitted ? originals.length : 0)
  )
    throw new Error('The printer returned different Book history.');
  const request = value.request;
  if (expected && groupRequestKey(request) !== groupRequestKey(expected))
    throw new Error('The printer returned a different print request. Check Book history.');
  if (
    value.packets.some(
      (row, index) =>
        !record(row) ||
        !record(row.request) ||
        !record(row.request.selection) ||
        !record(row.request.selection.artifact) ||
        row.request.selection.artifact.artifact_id !== originals[index].artifact.artifact_id ||
        row.request.selection.artifact.sha256 !== originals[index].artifact.sha256 ||
        JSON.stringify(row.book_sections) !== JSON.stringify(originals[index].section_names) ||
        row.request.staple !== (originals[index].staple ? request.staple : 'None') ||
        typeof row.attempted !== 'boolean',
    )
  )
    throw new Error('The printer returned different Book groups.');
  return value as BookPrintStatus;
}

export default function BookPrinting({
  selection,
  originals,
  online,
}: {
  selection: ReportSelection;
  originals: BookOriginalView[];
  online: boolean;
}) {
  const [queues, setQueues] = useState<string[]>([]);
  const {
    printer: queue,
    setPrinter: setQueue,
    copies,
    setCopies,
    paper,
    preferredStaple,
  } = usePrintFormPreferences(selection.context.instance_id, 'book', queues);
  const [staple, setStaple] = useState(!!preferredStaple);
  const output = usePrintOutputCheck(queue, copies, staple ? 'StapleTopLeft' : 'None', paper);
  const [confirmed, confirm] = useState(false);
  const [device, setDevice] = useState('');
  const [group, setGroup] = useState<BookPrintStatus | null>(null);
  useEffect(() => {
    if (!group) return;
    const { request, packets } = group;
    observePrintGroup(
      localStorage,
      request.selection.context,
      'books',
      request.selection.job_id,
      request.device_id,
      {
        group_id: request.group_id,
        revision: group.revision,
        admitted: group.admitted,
        attempted: packets.filter((row) => row.attempted).length,
        packet_count: packets.length,
        uncertain: packets.filter((row) => row.attempted && row.receipt?.state !== 'submitted')
          .length,
      },
    );
  }, [group]);
  const [dispatch, setDispatch] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState<PrintGroupRequest | null>(null);
  const [recovery, setRecovery] = useState<RecoveryState>('unknown');
  const [older, setOlder] = useState(false);
  const connected = useRef(online);
  useLayoutEffect(() => {
    connected.current = online;
    return () => {
      connected.current = false;
    };
  }, [online]);
  useSessionWork('books', pending ? 'pending' : null);
  const active = useRef(false);
  const key = `pcmrp-service:v1:${selection.context.instance_id}:${selection.job_id}:book-print`;

  const handle = async (action: () => Promise<unknown>) => {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : 'Print operation failed. Check print status.',
      );
    } finally {
      active.current = false;
      setBusy(false);
    }
  };

  function clearVerified(request: PrintGroupRequest) {
    const stored = retainedIntent();
    if (stored) {
      if (groupRequestKey(stored) !== groupRequestKey(request))
        throw new Error('The saved print request changed. Check print status again.');
      localStorage.removeItem(key);
    }
    setPending(null);
    setRecovery('unknown');
  }

  // A status lookup never starts a print. Only an exact, retained group can
  // acknowledge the original request, even when other groups are newer.
  async function refresh(current = () => true, sending = false) {
    const history = readGroupHistory(
      await sidecarCall('service.books.print.history', selection),
      selection,
    );
    if (!current()) return false;
    const stored = retainedIntent();
    const request = pending ?? stored;
    const latest = history.groups.at(-1);
    const head = request
      ? history.groups.find((entry) => entry.group_id === request.group_id)
      : latest;
    if (request) {
      setPending(request);
      setDevice(history.device_id);
      if (!sending) setRecovery('unknown');
      if (request.device_id !== history.device_id) {
        setRecovery('device');
        return false;
      }
      if (!head) {
        if (!stored || groupRequestKey(stored) !== groupRequestKey(request))
          throw new Error('The saved print request changed. Check Book history.');
        if (latest) {
          setRecovery('different');
          return false;
        }
        const printers = await sidecarCall<{ name: string }[]>('service.books.print.printers', {});
        if (!current()) return false;
        if (!Array.isArray(printers) || !printers.some((p) => p?.name === request.printer_name)) {
          setRecovery('unavailable');
          return false;
        }
        setRecovery('absent');
        return true;
      }
    }
    if (head) {
      const status = await sidecarCall('service.books.print.status', {
        selection,
        group_id: head.group_id,
      });
      if (!current()) return false;
      const verified = bookStatus(status, selection, originals, head.group_id, request);
      if (verified.request.device_id !== history.device_id || verified.revision < head.revision)
        throw new Error('The print history changed. Check print status again.');
      if (request) clearVerified(verified.request);
      setOlder(head !== latest);
      setGroup(verified);
      setDispatch(head.group_id);
    }
    setDevice(history.device_id);
    return false;
  }
  const initialStatus = useEffectEvent(refresh);
  useEffect(() => {
    let mounted = true;
    void initialStatus(() => mounted).catch(() => {
      if (mounted) setMessage('Could not load printer history. Check print status to retry.');
    });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    let closed = false;
    void sidecarCall<{ name: string }[]>('service.books.print.printers', {})
      .then((values) => {
        if (!closed && Array.isArray(values)) setQueues(values.map(({ name }) => name));
      })
      .catch(() => {
        if (!closed) setMessage('Printer queues are unavailable.');
      });
    return () => {
      closed = true;
    };
  }, []);

  function retainedIntent() {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const intent: unknown = JSON.parse(raw);
    if (
      !validGroupRequest(intent) ||
      intent.replaces !== null ||
      (intent.staple !== 'None' && intent.staple !== 'StapleTopLeft') ||
      selectionKey(intent.selection) !== selectionKey(selection)
    )
      throw new Error('Saved print intent could not be verified.');
    return intent;
  }

  async function submit(request: PrintGroupRequest) {
    if (!connected.current) throw new Error('Reconnect before sending any pages.');
    const saved = retainedIntent();
    if (!saved || groupRequestKey(saved) !== groupRequestKey(request))
      throw new Error('The saved print request changed. Check Book history.');
    setDispatch(request.group_id);
    setPending(request);
    setRecovery('unknown');
    const status = await sidecarCall('service.books.print.submit', request);
    const verified = bookStatus(status, selection, originals, request.group_id, request);
    clearVerified(verified.request);
    setGroup(verified);
  }

  const print = () =>
    handle(async () => {
      if (!device || !queue || !confirmed || !output.allowed || !validCopies(Number(copies)))
        throw new Error('Choose a printer and confirm direct PDF support.');
      if (!(await output.beforeSubmit())) return;
      if (retainedIntent())
        throw new Error('Recover the existing print intent before creating another.');
      const request: PrintGroupRequest = {
        group_id: crypto.randomUUID(),
        device_id: device,
        selection,
        printer_name: queue,
        copies: Number(copies),
        staple: staple ? 'StapleTopLeft' : 'None',
        direct_pdf_confirmed: true,
        replaces: null,
        replaces_revision: null,
        duplicate_risk_confirmed: false,
      };
      const encoded = JSON.stringify(request);
      localStorage.setItem(key, encoded);
      if (localStorage.getItem(key) !== encoded)
        throw new Error('Could not save the print intent.');
      await submit(request);
    });

  const recover = (verify: () => Promise<boolean>) =>
    handle(async () => {
      if (!pending || recovery !== 'absent' || !connected.current) return;
      // Check again in case the missing receipt arrived after the operator's review.
      if (!(await refresh(undefined, true)) || !(await verify())) return;
      await submit(pending);
    });

  const resume = () =>
    handle(async () => {
      if (!group || older || !connected.current) return;
      const destination = group.request.printer_name + ' · ' + bookPrintOptions(group.request);
      if (!window.confirm('Continue with the unstarted print groups only?\n\n' + destination))
        return;
      const status = await sidecarCall('service.books.print.resume', {
        request: group.request,
        expected_revision: group.revision,
        remaining_risk_confirmed: true,
      });
      setGroup(bookStatus(status, selection, originals, group.request.group_id, group.request));
    });

  const cancel = async () => {
    try {
      const value = await sidecarCall<{ remaining_cancelled: boolean }>(
        'service.books.print.cancel',
        { selection, group_id: dispatch },
      );
      if (value.remaining_cancelled === true)
        setMessage('Unstarted groups paused. A group already printing will finish.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not pause the remaining groups.');
    }
  };

  return (
    <section className="book-print" aria-label="Print Production Book">
      <div className="book-output-name">
        <Printer size={22} aria-hidden="true" />
        <div>
          <h2>Print Production Book</h2>
          <p>
            {originals.length} groups ·{' '}
            {originals.reduce((sum, row) => sum + row.artifact.page_count, 0)} pages
          </p>
        </div>
      </div>
      <details className="book-print-groups">
        <summary>View print groups</summary>
        <ol className="list-decimal pl-6 text-sm">
          {originals.map((row) => (
            <li key={row.artifact.artifact_id}>
              {row.section_names.join(', ')} · {row.artifact.page_count} pages
              {row.staple ? ' · Staple if selected' : ''}
            </li>
          ))}
        </ol>
      </details>
      {!pending && (group || (!device && message)) && (
        <button className={button} disabled={busy} onClick={() => void handle(refresh)}>
          Check print status
        </button>
      )}
      {!device && !message && <p role="status">Loading printer choices…</p>}
      {pending && (
        <BookPrintRecovery
          key={groupRequestKey(pending)}
          request={pending}
          state={recovery}
          online={online}
          busy={busy}
          refresh={() => void handle(refresh)}
          send={recover}
        />
      )}
      {device && !group && !pending && (
        <div className="book-printer-options">
          <label className="book-field">
            Printer{' '}
            <select
              className="book-input"
              disabled={busy}
              value={queue}
              onChange={(event) => {
                setQueue(event.target.value);
                confirm(false);
              }}
            >
              <option value="">Choose printer</option>
              {queues.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <label className="book-field">
            Copies{' '}
            <input
              type="number"
              min="1"
              max="99"
              className="book-input book-copies"
              disabled={busy}
              value={copies}
              onChange={(event) => setCopies(event.target.value)}
            />
          </label>
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={staple}
              disabled={busy}
              onChange={(event) => setStaple(event.target.checked)}
            />
            Staple grouped sections
          </label>
          <PrintOutputCheck name="Book" output={output} disabled={busy} />
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy || !queue}
              onChange={(event) => confirm(event.target.checked)}
            />
            This printer supports direct PDF printing
          </label>
          <div className="book-actions">
            <button
              className="book-btn book-primary"
              disabled={
                busy ||
                !online ||
                !queue ||
                !confirmed ||
                !output.allowed ||
                !validCopies(Number(copies))
              }
              onClick={print}
            >
              Print Book
            </button>
          </div>
        </div>
      )}
      {dispatch && !older && (!pending || busy) && (
        <button className={button} onClick={() => void cancel()}>
          Cancel remaining
        </button>
      )}
      {group && !pending && (
        <div className="min-w-0 space-y-2">
          <p className="wrap-anywhere">
            <strong>
              <bdi>{group.request.printer_name}</bdi>
            </strong>{' '}
            · {bookPrintOptions(group.request)}
          </p>
          <p>
            {group.packets.filter((row) => row.receipt?.state === 'submitted').length} submitted ·{' '}
            {group.admitted
              ? group.packets.filter((row) => !row.attempted).length + ' unstarted'
              : 'Waiting to start'}
          </p>
          {older && (
            <p role="status">
              This is your original print group. Check print status to see the latest group.
            </p>
          )}
          {group.remaining_cancelled && <p>Remaining groups are paused.</p>}
          {group.remaining_cancelled && <RecoveryHelp topic="book-print" />}
          {group.admitted && (
            <BinderChecks
              online={online && device === group.request.device_id && !busy}
              target={binderTarget(
                'book',
                selection,
                group.request.device_id,
                group.request.group_id,
              )}
              pages={originals.map((row) => ({
                name: row.section_names.join(', '),
                pages: row.artifact.page_count,
              }))}
            />
          )}
          {group.packets.some((row) => row.attempted && row.receipt?.state !== 'submitted') && (
            <p role="alert">Review the printer before submitting anything again.</p>
          )}
          {!older && (!group.admitted || group.packets.some((row) => !row.attempted)) && (
            <button className={button} disabled={busy || !online} onClick={resume}>
              Continue unstarted groups
            </button>
          )}
        </div>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
