import { useEffect, useState } from 'react';
import type { IndividualWorkResponse, PacketInspection } from './generated/types.gen';
import type { ServiceIndividualSession } from './individualSession';
import { packetReference, parsePacketReference, type PacketLookup } from './workOrderPacket';
import { WorkOrderStatus } from './WorkOrderStatus';

type Source = { session: ServiceIndividualSession; online: boolean };
type Query = Source & { lookup: PacketLookup };
const field = 'min-w-0 w-full rounded border border-surface-3 bg-surface-1 p-2 text-sm text-lift';
const reminder =
  'Compare the part, revision and quantity with the sheet. Looking up or printing a packet never releases work.';

function Check({ lookup, session }: Omit<Query, 'online'>) {
  const [result, setResult] = useState<PacketInspection | 'error' | 'expired' | null>(null);
  const { job_id, packet_number } = lookup;
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let until: number | undefined;
    function expire() {
      if (controller.signal.aborted || until === undefined) return;
      clearTimeout(timer);
      const delay = until - Date.now();
      if (delay <= 0) setResult('expired');
      else timer = setTimeout(expire, Math.min(delay, 2147483647));
    }
    document.addEventListener('visibilitychange', expire);
    void session.inspectPacket({ job_id, packet_number }, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        setResult(next);
        if (next.valid_until) {
          until = Date.parse(next.valid_until);
          expire();
        }
      },
      () => {
        if (!controller.signal.aborted) setResult('error');
      },
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [session, job_id, packet_number]);
  if (!result)
    return (
      <p role="status" className="text-steel">
        Checking the saved packet and current job…
      </p>
    );
  if (result === 'error')
    return (
      <p role="status" className="text-warning">
        Unable to verify the packet. Check the sheet ID and account, then refresh.
      </p>
    );
  if (result === 'expired')
    return (
      <p role="status" className="text-warning">
        The verification expired. Refresh before using job or material information.
      </p>
    );
  return <WorkOrderStatus status={result} />;
}

function Inspection({ lookup, session, online }: Query) {
  const [refresh, setRefresh] = useState(0);
  return (
    <div className="space-y-3 text-sm">
      {online ? (
        <Check
          key={packetReference(lookup.job_id, lookup.packet_number) + '-' + refresh}
          lookup={lookup}
          session={session}
        />
      ) : (
        <p role="status" className="text-warning">
          Reconnect to verify this packet.
        </p>
      )}
      <button
        type="button"
        className="workspace-button"
        disabled={!online}
        onClick={() => setRefresh(refresh + 1)}
      >
        Refresh verification
      </button>
    </div>
  );
}

export function SheetLookup({ session, online }: Source) {
  const [text, setText] = useState('');
  const [lookup, setLookup] = useState<PacketLookup | null>(null);
  const [attempt, setAttempt] = useState(0);
  const parsed = parsePacketReference(text);
  return (
    <details
      className="workspace-panel space-y-3 text-sm"
      onToggle={(event) => {
        if (!event.currentTarget.open) setLookup(null);
      }}
    >
      <summary className="cursor-pointer font-semibold text-lift">
        Verify a printed Work Order
      </summary>
      <p className="text-xs text-steel">
        {reminder} For older sheets without an ID, reopen the saved PDFs in Work Order history.
      </p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (online && parsed) {
            setAttempt(attempt + 1);
            setLookup(parsed);
          }
        }}
      >
        <label className="min-w-0 flex-1 flex flex-col gap-1 text-steel">
          Work Order sheet ID
          <input
            className={field + ' font-mono'}
            autoComplete="off"
            maxLength={64}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setLookup(null);
            }}
            placeholder="WO-…-001"
          />
        </label>
        <button type="submit" className="workspace-button" disabled={!online || !parsed}>
          Verify sheet
        </button>
      </form>
      {text && !parsed && (
        <p role="status" className="text-xs text-steel">
          Enter the complete WO code, including the final three packet digits.
        </p>
      )}
      {!online && <p className="text-steel">Connect to the service to verify a sheet.</p>}
      {lookup && online && (
        <Inspection key={attempt} lookup={lookup} session={session} online={online} />
      )}
    </details>
  );
}

export function GeneratedPacketStatus({
  session,
  online,
  job,
}: Source & { job: IndividualWorkResponse }) {
  const [number, setNumber] = useState(1);
  const packets = job.pdf!.packets;
  return (
    <section
      className="mt-5 border-t border-surface-3 pt-4 space-y-3"
      aria-label="Release and progress"
    >
      <h3 className="font-semibold">Release and progress</h3>
      <p className="text-xs text-steel">{reminder}</p>
      {packets.length > 1 && (
        <label className="flex flex-col gap-1 text-sm text-steel">
          Packet to verify
          <select
            className={field}
            value={number}
            onChange={(event) => setNumber(Number(event.target.value))}
          >
            {packets.map((packet, index) => (
              <option key={packet.artifact.artifact_id} value={index + 1}>
                {index + 1} · {packet.part_number} · quantity {packet.qty}
              </option>
            ))}
          </select>
        </label>
      )}
      <Inspection
        lookup={{ job_id: job.job_id, packet_number: number }}
        session={session}
        online={online}
      />
    </section>
  );
}
