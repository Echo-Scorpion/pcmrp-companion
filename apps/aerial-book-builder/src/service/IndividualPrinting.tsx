import { PartNumberLink } from './PartNumberLink';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ReportSelection } from './reportFiles';
import { IndividualPrintSession } from './individualPrintSession';
import { BinderChecks } from './BinderChecks';
import { binderTarget } from './binderReview';
import type { PrintGroupPacket, PrintGroupStatus } from './individualPrintProtocol';
import type { PrintRequest } from './reportPrintProtocol';
import { usePrintFormPreferences } from './workstationPrintPreferences';
import { usePrintOutputCheck } from './usePrinterChecks';
import { useSessionWork } from './sessionWork';
import { PrintOutputCheck } from './PrinterCheck';

// Operate extension: inherit the incumbent Work Orders tokens and plain rules.
// Keep printer preferences, per-packet uncertainty and explicit recovery visible.
const button =
  'rounded border border-surface-3 px-3 py-1.5 text-sm text-lift hover:bg-surface-2 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent';
const input =
  'min-w-0 max-w-full rounded border border-surface-3 bg-surface-1 px-3 py-2 text-sm text-lift focus-visible:outline-2 focus-visible:outline-accent';
const stapleLabels: Record<PrintRequest['staple'], string> = {
  None: 'No staple',
  StapleTopLeft: 'Top left',
  StapleTopRight: 'Top right',
  StapleDualLeft: 'Two on left',
  StapleDualTop: 'Two on top',
};

export default function IndividualPrinting({
  selection,
  packetCount,
  online,
}: {
  selection: ReportSelection;
  packetCount?: number;
  online: boolean;
}) {
  const [session] = useState(() => {
    try {
      return new IndividualPrintSession(selection, window.localStorage);
    } catch {
      return null;
    }
  });
  return session ? (
    <Workspace
      instanceId={selection.context.instance_id}
      session={session}
      packetCount={packetCount}
      online={online}
    />
  ) : (
    <p role="alert" className="mt-4 text-sm text-warning">
      Print recovery storage is unavailable. Restore storage and reopen these controls.
    </p>
  );
}
function Workspace({
  instanceId,
  session,
  packetCount: expectedCount,
  online,
}: {
  session: IndividualPrintSession;
  instanceId: string;
  packetCount?: number;
  online: boolean;
}) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  useEffect(() => session.start(), [session]);
  const { printer, setPrinter, copies, setCopies, paper, preferredStaple } =
    usePrintFormPreferences(
      instanceId,
      'work_order',
      state.printers.map(({ name }) => name),
      state.connected && !state.busy ? session.printers : undefined,
    );
  const [staple, setStaple] = useState<PrintRequest['staple']>(preferredStaple ?? 'None');
  const output = usePrintOutputCheck(printer, copies, staple, paper);
  const [direct, setDirect] = useState(false),
    [duplicateToken, setDuplicateToken] = useState('');
  const latest = state.groups.at(-1);
  const packetCount =
    expectedCount ?? (state.selected?.packets.length || latest?.packet_count || undefined);
  const parent =
    state.selected?.request.group_id === latest?.group_id &&
    state.selected?.revision === latest?.revision
      ? state.selected
      : null;
  const confirmation = parent
    ? JSON.stringify([parent.request.group_id, parent.revision, printer, copies, staple])
    : '';
  const waiting = state.busy || output.verifying;
  const ready =
    online && state.connected && !waiting && !state.storageError && !state.pending.length;
  const validCopies =
    Number.isInteger(Number(copies)) && Number(copies) >= 1 && Number(copies) <= 99;
  const canSubmit =
    ready &&
    output.allowed &&
    printer !== '' &&
    direct &&
    validCopies &&
    (!latest || (parent?.admitted && duplicateToken === confirmation));
  useSessionWork('work-orders', 'pending', state.pending.length);
  return (
    <section
      aria-label="Print Work Order packet group"
      className="mt-5 space-y-4 border-t border-surface-3 pt-5"
    >
      <div>
        <h3 className="font-heading text-lg font-semibold">Print packet group</h3>
        <p className="mt-1 text-sm text-steel">
          Print {packetCount === undefined ? 'the retained' : packetCount} packets in retained
          order. Copies repeat each packet; stapling applies separately to each packet. All
          originals are verified before printing starts.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          className={button}
          disabled={!online || waiting}
          onClick={() => void session.refresh()}
        >
          Check group history
        </button>
        <button className={button} disabled={waiting} onClick={() => void session.printers()}>
          Load Windows printers
        </button>
      </div>
      {state.storageError && (
        <p role="alert" className="text-sm text-warning">
          Print recovery storage needs attention. New submissions are paused; existing evidence is
          preserved.
        </p>
      )}
      {!online && (
        <p className="text-sm text-warning">
          Reconnect to the backend before submitting or continuing a print group.
        </p>
      )}
      {state.pending.map((command) => (
        <div key={command.id} className="space-y-2 border-t border-surface-3 pt-3">
          <p className="text-sm text-warning">
            Unconfirmed {command.body.kind === 'resume' ? 'continuation' : 'print request'} ·{' '}
            {command.body.request.printer_name} · {command.body.request.copies}{' '}
            {command.body.request.copies === 1 ? 'copy' : 'copies'}
          </p>
          <p className="text-sm text-steel">
            {command.body.kind === 'resume'
              ? 'Recovery reads the saved group result. Review it before choosing Continue again.'
              : 'Recovery reads an admitted group, or submits this exact saved intent if it never arrived. It never resumes an admitted group.'}
          </p>
          {state.deviceId && state.deviceId !== command.body.request.device_id ? (
            <p className="text-sm text-warning">Recover this intent on its original device.</p>
          ) : (
            <button
              className={button}
              disabled={!online || !state.connected || state.busy || state.storageError}
              onClick={() => void session.recover(command.id)}
            >
              Recover saved group intent
            </button>
          )}
        </div>
      ))}
      {state.groups.length > 0 && (
        <label className="flex flex-col gap-1 text-sm text-steel">
          Retained print groups
          <select
            aria-label="Work Order print group history"
            className={input}
            value={state.selected?.request.group_id ?? ''}
            disabled={!online || !state.connected || waiting}
            onChange={(event) => {
              setDuplicateToken('');
              void session.select(event.target.value);
            }}
          >
            <option value="" disabled>
              Select a group to review its packets
            </option>
            {[...state.groups].reverse().map((group) => (
              <option key={group.group_id} value={group.group_id}>
                Group {group.ordinal} · {group.attempted}/{group.packet_count} attempted
                {group.uncertain ? ` · ${group.uncertain} uncertain` : ''}
                {!group.admitted ? ' · admission incomplete' : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      {state.selected && (
        <GroupReview
          key={'GroupReview:' + state.selected.request.group_id}
          group={state.selected}
          ready={ready && state.selected.request.group_id === latest?.group_id}
          resume={session.resume}
        />
      )}
      {state.selected?.admitted && (
        <BinderChecks
          key={'BinderChecks:' + state.selected.request.group_id}
          online={
            online &&
            state.connected &&
            state.selected.request.device_id === state.deviceId &&
            !state.busy
          }
          target={binderTarget(
            'individual',
            state.selected.request.selection,
            state.selected.request.device_id,
            state.selected.request.group_id,
          )}
          pages={state.selected.packets.map((packet) => ({
            name: packet.part_number,
            pages: packet.request.selection.artifact.page_count,
          }))}
          replaces={state.selected.request.replaces}
        />
      )}
      <form
        className="space-y-3 border-t border-surface-3 pt-4"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!canSubmit || !(await output.beforeSubmit()) || session.getSnapshot() !== state)
            return;
          if (
            await session.submit({
              printer_name: printer,
              copies: Number(copies),
              staple,
              direct_pdf_confirmed: direct,
              replaces: parent?.request.group_id ?? null,
              replaces_revision: parent?.revision ?? null,
              duplicate_risk_confirmed: !!parent && duplicateToken === confirmation,
            })
          )
            setDuplicateToken('');
        }}
      >
        <h4 className="font-semibold">{latest ? 'New linked reprint' : 'New print group'}</h4>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-0 flex-col gap-1 text-sm text-steel">
            Printer
            <select
              className={input}
              aria-label="Work Order printer"
              value={printer}
              disabled={waiting}
              onChange={(event) => {
                setPrinter(event.target.value);
                setDirect(false);
              }}
            >
              <option value="">Select a Windows queue</option>
              {state.printers.map((row) => (
                <option key={row.name} value={row.name}>
                  {row.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm text-steel">
            Copies per packet
            <input
              className={`${input} w-24`}
              aria-label="Work Order copies per packet"
              type="number"
              required
              min={1}
              max={99}
              step={1}
              value={copies}
              disabled={waiting}
              onChange={(event) => setCopies(event.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-steel">
            Stapling per packet
            <select
              className={input}
              aria-label="Work Order stapling"
              value={staple}
              disabled={waiting}
              onChange={(event) => setStaple(event.target.value as PrintRequest['staple'])}
            >
              {Object.entries(stapleLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <PrintOutputCheck name="Work Order" output={output} disabled={waiting} />
        <label className="flex items-start gap-2 text-sm text-steel">
          <input
            type="checkbox"
            checked={direct}
            disabled={!printer || waiting}
            onChange={(event) => setDirect(event.target.checked)}
          />
          This queue accepts direct PDF/PJL. I have checked the printer's support.
        </label>
        {latest &&
          (parent ? (
            <label className="flex items-start gap-2 text-sm text-warning">
              <input
                type="checkbox"
                checked={duplicateToken === confirmation}
                disabled={!ready || !parent.admitted}
                onChange={(event) => setDuplicateToken(event.target.checked ? confirmation : '')}
              />
              I have reviewed Group {parent.ordinal} and the physical output. A new print group may
              produce duplicate copies of every retained packet.
            </label>
          ) : (
            <p className="text-sm text-steel">
              Select the latest group and review its packet results before a linked reprint.
            </p>
          ))}
        <button type="submit" className={button} disabled={!canSubmit}>
          {latest
            ? `Reprint all ${packetCount === undefined ? '' : `${packetCount} `}retained packets`
            : packetCount === undefined
              ? 'Print retained packet group'
              : `Print ${packetCount} packets`}
        </button>
      </form>
      <p role="status" className="text-sm text-steel">
        {state.busy ? 'Checking or processing the print group…' : state.message}
      </p>
      <p className="text-xs text-steel">
        Windows submission receipts do not confirm physical output. Reopening these controls never
        resumes printing.
      </p>
    </section>
  );
}
function packetState(row: PrintGroupPacket) {
  if (!row.attempted) return 'Not attempted';
  if (row.journal_unavailable) return 'Attempted · journal unavailable';
  if (row.refused) return 'Not submitted · request refused';
  if (!row.receipt) return 'Attempted · result unknown';
  if (row.receipt.state === 'submitted')
    return row.receipt.cleanup_failed ? 'Submitted · cleanup uncertain' : 'Submitted to Windows';
  return row.receipt.state === 'uncertain' ? 'Submission uncertain' : 'Not submitted';
}
function GroupReview({
  group,
  ready,
  resume,
}: {
  group: PrintGroupStatus;
  ready: boolean;
  resume: IndividualPrintSession['resume'];
}) {
  const [page, setPage] = useState(0),
    [acknowledged, setAcknowledged] = useState(0);
  const remaining = group.packets.filter((row) => !row.attempted).length;
  const unknown = group.packets.some(
    (row) =>
      row.attempted &&
      (!row.receipt || row.receipt.state !== 'submitted' || row.receipt.cleanup_failed),
  );
  const first = page * 50,
    rows = group.packets.slice(first, first + 50);
  return (
    <section aria-label="Retained packet submission results" className="space-y-3">
      <div>
        <h4 className="font-semibold">Group {group.ordinal} results</h4>
        <p className="mt-1 break-words text-sm text-steel">
          {group.request.printer_name} · {group.request.copies}{' '}
          {group.request.copies === 1 ? 'copy' : 'copies'} per packet ·{' '}
          {stapleLabels[group.request.staple]}
        </p>
      </div>
      {!group.admitted ? (
        <p className="text-sm text-warning">
          Admission was interrupted before printing could start. Complete it explicitly to verify
          the originals and print this saved group.
        </p>
      ) : (
        <ol start={first + 1} className="divide-y divide-surface-3 border-y border-surface-3">
          {rows.map((row, index) => (
            <li
              key={row.request.submission_id}
              className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 text-sm"
            >
              <span>
                <span className="mr-2 text-steel">{first + index + 1}.</span>
                <PartNumberLink className="break-all font-mono" partNumber={row.part_number} />
                <span className="ml-2 text-steel">
                  quantity {row.qty} · {row.request.selection.artifact.page_count} pages
                </span>
              </span>
              <span
                className={
                  row.attempted && (!row.receipt?.end_doc_confirmed || row.receipt.cleanup_failed)
                    ? 'text-warning'
                    : 'text-steel'
                }
              >
                {packetState(row)}
              </span>
            </li>
          ))}
        </ol>
      )}
      {group.packets.length > 50 && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-steel">
          <button className={button} disabled={page === 0} onClick={() => setPage(page - 1)}>
            Previous packets
          </button>
          <span>
            {first + 1}–{first + rows.length} of {group.packets.length}
          </span>
          <button
            className={button}
            disabled={first + 50 >= group.packets.length}
            onClick={() => setPage(page + 1)}
          >
            Next packets
          </button>
        </div>
      )}
      {unknown && (
        <label className="flex items-start gap-2 text-sm text-warning">
          <input
            type="checkbox"
            checked={acknowledged === group.revision}
            disabled={!ready}
            onChange={(event) => setAcknowledged(event.target.checked ? group.revision : 0)}
          />
          I have reviewed the uncertain or refused packets. Continue only packets never attempted;
          do not resend earlier packets.
        </label>
      )}
      {(!group.admitted || remaining > 0) && (
        <button
          className={button}
          disabled={!ready || (unknown && acknowledged !== group.revision)}
          onClick={() => void resume(unknown && acknowledged === group.revision)}
        >
          {group.admitted
            ? `Continue ${remaining} unattempted ${remaining === 1 ? 'packet' : 'packets'}`
            : 'Complete admission and print this group'}
        </button>
      )}
    </section>
  );
}
