import type { EcnDependency, EcnQueueItem } from './generated/types.gen';

function elapsed(start: string, end: string) {
  const minutes = Math.max(0, Math.floor((Date.parse(end) - Date.parse(start)) / 60000));
  if (!Number.isFinite(minutes)) return 'Age unavailable';
  if (minutes < 1) return 'Under 1 minute';
  if (minutes < 60) return minutes === 1 ? '1 minute' : minutes + ' minutes';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? '1 hour' : hours + ' hours';
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day' : days + ' days';
}

export function EcnWaiting({ row, observedAt }: { row: EcnQueueItem; observedAt?: string | null }) {
  if (row.status === 'verified' || !row.waiting_since || !observedAt) return null;
  return (
    <small title={'Since ' + new Date(row.waiting_since).toLocaleString()}>
      {elapsed(row.waiting_since, observedAt)} · Next · {row.next_role}
    </small>
  );
}

function waitingFor(item: EcnDependency) {
  if (item.requirement === 'capture') return 'Verified · awaiting source capture';
  if (item.requirement === 'changed') return 'Saved link changed · review in the BOM editor';
  if (item.status === 'approved') return 'Approved · awaiting release';
  if (item.status === 'submitted') return 'Submitted · awaiting approval';
  if (item.status === 'preliminary') return 'Preliminary · awaiting submission';
  return 'Needs approval or release';
}
export function EcnDependencies({
  row,
  onOpen,
  disabled,
}: {
  row: EcnQueueItem;
  onOpen: (dependency: EcnDependency) => void;
  disabled: boolean;
}) {
  return (
    <section className="brq-dependencies" aria-label="Blocking components">
      <h3>Preliminary · waiting for components</h3>
      <p>
        Review can start once these components are available in the captured inventory. Recheck any
        changed links in the BOM.
      </p>
      {row.dependencies?.map((item) => (
        <div key={item.part_number}>
          <button
            type="button"
            disabled={disabled}
            className="settings-button"
            onClick={() => onOpen(item)}
          >
            Open {item.kind === 'part' ? 'part' : 'BOM'} {item.part_number}
          </button>
          <span>{waitingFor(item)}</span>
        </div>
      ))}
    </section>
  );
}
