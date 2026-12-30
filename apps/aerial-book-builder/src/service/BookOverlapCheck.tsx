import { useEffect, useState } from 'react';
import type {
  BookOverlap,
  BookOverlapBuild,
  IndividualPreparationView,
  IndividualSeparateRequest,
} from './generated/types.gen';
import type { ServiceIndividualSession } from './individualSession';
import { documentIdentity } from './documentOriginal';
import { PartNumberLink } from './PartNumberLink';
import { overlapWarning } from './workOrderOverlap';

type Props = {
  reviewed: IndividualPreparationView;
  session: ServiceIndividualSession;
  onSeparate: (request: IndividualSeparateRequest | null | undefined) => void;
};

function caption(build: BookOverlapBuild) {
  return [
    'Packet ' + build.packet_number,
    build.sales_order || 'No order',
    build.unit_parts.join(', '),
  ].join(' · ');
}

export function EarlierPacket({
  build,
  reviewed,
  confirmed,
}: {
  build: BookOverlapBuild;
  reviewed: IndividualPreparationView;
  confirmed: boolean;
}) {
  const packets = new Map(reviewed.packets.map((packet) => [packet.part_number, packet]));
  return (
    <div className="space-y-2">
      <p className="font-medium text-lift break-words">{caption(build)}</p>
      {build.unit_parts.length > 1 && (
        <p className="text-steel">
          Book quantities cover this whole packet across its listed units.
        </p>
      )}
      {build.lines.length ? (
        <div className="overflow-auto max-h-60">
          <table
            className="workspace-data w-full text-left tabular-nums"
            aria-label="Earlier Book packet"
          >
            <thead>
              <tr>
                {['Assembly', 'Book · rev', 'Manual · rev', 'Check'].map((name) => (
                  <th key={name} className="p-2" scope="col">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {build.lines.map((line) => {
                const packet = packets.get(line.part_number)!;
                return (
                  <tr key={JSON.stringify([line.part_number, line.revision])}>
                    <th scope="row" className="p-2 font-normal">
                      <PartNumberLink partNumber={line.part_number} />
                      {line.occurrences > 1 && (
                        <p className="text-xs text-steel">{line.occurrences} occurrences</p>
                      )}
                    </th>
                    <td className="p-2">
                      {line.quantity} · {line.revision || 'unknown'}
                    </td>
                    <td className="p-2">
                      {packet.qty} · {packet.root.rev_level.trim() || 'unknown'}
                    </td>
                    <td className="p-2 whitespace-normal text-warning">
                      {overlapWarning(build, line, confirmed)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p>No selected assembly in this packet’s Work Orders.</p>
      )}
    </div>
  );
}

export default function BookOverlapCheck({ reviewed, session, onSeparate }: Props) {
  const [recent] = useState(() => session.recentBooks());
  const [input, setInput] = useState(recent[0] ?? '');
  const [query, setQuery] = useState(() => ({ id: recent[0] ?? '' }));
  const [result, setResult] = useState<BookOverlap | 'error' | null>(null);
  const [number, setNumber] = useState(0);
  const [separate, setSeparate] = useState(false);
  const [reason, setReason] = useState('');
  const book = result && result !== 'error' ? result : null;
  const matches = book?.builds.filter((build) => build.lines.length) ?? [];
  const shown = number ? book?.builds[number - 1] : matches[0];

  useEffect(() => {
    if (!query.id) return;
    const request = new AbortController();
    void session.compareBook(reviewed.preparation_id, query.id, request.signal).then(
      (value) => {
        if (!request.signal.aborted) setResult(value);
      },
      () => {
        if (!request.signal.aborted) setResult('error');
      },
    );
    return () => request.abort();
  }, [session, reviewed.preparation_id, query]);

  function selectBuild(packet: number) {
    setNumber(packet);
    setSeparate(false);
    setReason('');
    onSeparate(undefined);
  }
  function selectBook(id: string) {
    selectBuild(0);
    setInput(id);
    setResult(null);
    setQuery({ id });
  }
  function mark(checked: boolean, text: string) {
    setSeparate(checked);
    setReason(text);
    onSeparate(
      !checked
        ? undefined
        : !text.trim() || !book || !number
          ? null
          : { book_job_id: book.job_id, packet_number: number, reason: text.trim() },
    );
  }
  const field = 'min-w-0 max-w-full rounded border border-surface-3 bg-surface-1 p-2 text-lift';
  return (
    <section
      className="mt-4 border-t border-surface-3 pt-3 text-sm space-y-2"
      aria-label="Book overlap check"
    >
      <h3 className="font-semibold text-lift">Check earlier Book packets</h3>
      <p className="text-xs text-steel">
        Check one saved Book at a time. Confirm the build before treating a match as duplicate work.
        Your manual quantities stay unchanged.
      </p>
      {recent.length > 0 && (
        <label className="flex flex-col gap-1 text-steel">
          Recent Book on this device
          <select
            className={field}
            value={recent.includes(query.id) ? query.id : ''}
            onChange={(event) => selectBook(event.target.value)}
          >
            <option value="">Choose a saved Book</option>
            {recent.map((id, index) => (
              <option key={id} value={id}>
                {index === 0 ? 'Most recent' : 'Earlier ' + index} · {id}
              </option>
            ))}
          </select>
        </label>
      )}
      <details open={!recent.length || undefined}>
        <summary className="cursor-pointer text-steel">Look up a Book by ID</summary>
        <div className="flex flex-wrap gap-2 items-end mt-2">
          <label className="flex flex-1 min-w-0 flex-col gap-1 text-steel">
            Book preparation or PDF job ID
            <input
              className={field + ' font-mono'}
              maxLength={32}
              autoComplete="off"
              value={input}
              onChange={(event) => {
                if (query.id) selectBook('');
                setInput(event.target.value.trim().toLowerCase());
              }}
            />
          </label>
          <button
            className="workspace-button"
            disabled={!documentIdentity.test(input)}
            onClick={() => selectBook(input)}
          >
            Check Book
          </button>
        </div>
      </details>
      {query.id && result === null && (
        <p role="status" className="text-steel">
          Checking saved Book…
        </p>
      )}
      {result === 'error' && (
        <p role="status" className="text-warning">
          Book unavailable. Check a completed Book saved under this account.
        </p>
      )}
      {book && (
        <>
          <p className="text-steel break-words">
            {book.generated ? 'Generated Book' : 'Book preparation'} · {book.business_date} ·{' '}
            {book.job_id}
          </p>
          <p role="status" className={matches.length ? 'text-warning' : 'text-steel'}>
            {matches.length
              ? `${matches.length} Book packet(s) include a selected assembly. Review the revision and quantity.`
              : 'No selected assemblies in this Book’s Work Orders.'}
          </p>
          {!!matches.length && (
            <label className="flex flex-col gap-1 text-steel">
              Build for this manual request
              <select
                className={field}
                value={number}
                onChange={(event) => selectBuild(Number(event.target.value))}
              >
                <option value={0}>Unconfirmed · showing first possible match</option>
                {book.builds.map((build) => (
                  <option key={build.packet_number} value={build.packet_number}>
                    {caption(build)} · {build.lines.length ? 'includes selection' : 'no match'}
                  </option>
                ))}
              </select>
            </label>
          )}
          {shown && <EarlierPacket build={shown} reviewed={reviewed} confirmed={!!number} />}
          {!!number && !!shown?.lines.length && (
            <>
              <label className="flex gap-2 items-start">
                <input
                  type="checkbox"
                  className="mt-1 accent-accent"
                  checked={separate}
                  onChange={(event) => mark(event.target.checked, reason)}
                />
                Mark this run as a separate request
              </label>
              {separate && (
                <label className="flex flex-col gap-1 text-steel">
                  Reason for separate request
                  <input
                    className={field}
                    maxLength={256}
                    required
                    value={reason}
                    onChange={(event) => mark(true, event.target.value)}
                  />
                  <span className="text-xs">
                    Saved with the generated Work Orders. Leave out staff details.
                  </span>
                </label>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
