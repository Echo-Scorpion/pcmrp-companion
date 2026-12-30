import { useMemo, useState } from 'react';
import type { PlanningDetail } from './generated/types.gen';
import { areaLabel, inventoryTimeline } from './inventoryTimeline';
import './inventoryReview.css';

export function StockTimelinePanel({ part, detail }: { part: string; detail: PlanningDetail }) {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(30);
  const data = useMemo(
    () => (open ? inventoryTimeline(part, detail.evidence) : null),
    [open, part, detail],
  );
  return (
    <details className="inventory-review" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Stock and demand timeline</summary>
      {open &&
        (!data ? (
          <p className="text-warning">This capture has incomplete timeline evidence.</p>
        ) : (
          <>
            <p>
              <strong>
                {data.physical} total on hand · {data.restricted} restricted · {detail.on_hand}{' '}
                eligible
              </strong>
            </p>
            <small>
              Plan on {detail.as_of_date} · {detail.policy_version}
            </small>
            {(detail.freshness.is_stale || detail.freshness.offline) && (
              <p className="text-warning">Check the capture time before relying on these dates.</p>
            )}
            {data.areas.length > 0 ? (
              <dl>
                {data.areas.map((area) => (
                  <div key={area.slot}>
                    <dt>
                      {areaLabel(area.slot)} · {area.classification}
                    </dt>
                    <dd>{area.quantity}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p>No nonzero area balances recorded.</p>
            )}
            <small>
              Restricted stock counts toward the total only. Excluded and unreviewed areas count
              toward neither balance.
            </small>
            <p>Expected purchases can reduce To Make even when late. They are not stock on hand.</p>
            <ol aria-label="Purchases and demand by date">
              {data.events.slice(0, count).map((event) => (
                <li key={event.id}>
                  <small>
                    {event.date || 'Date unknown'} · {event.label}
                  </small>
                  <div>
                    <strong>{event.title}</strong>
                    <strong>{event.quantity}</strong>
                  </div>
                  {event.coverage.length > 0 && <p>{event.coverage.join(' · ')}</p>}
                  {event.links.map((text, i) => (
                    <small key={i}>{text}</small>
                  ))}
                </li>
              ))}
            </ol>
            {!data.events.length && <p>No open purchases or demand recorded.</p>}
            {data.events.length > count && (
              <button
                type="button"
                className="settings-button"
                onClick={() => setCount(count + 30)}
              >
                Show more dates ({data.events.length - count} remaining)
              </button>
            )}
          </>
        ))}
    </details>
  );
}
