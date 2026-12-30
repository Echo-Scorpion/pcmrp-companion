import type { PlanningSupplyEvidence } from '../types';

const warningMessages: Record<string, string> = {
  purchase_delivery_date_missing: 'Some incoming purchases have no delivery date.',
  purchase_delivery_overdue: 'Some incoming purchases are overdue.',
  purchase_delivery_after_need: 'Some incoming purchases are due after the order needs them.',
  demand_need_date_missing: 'Some orders have no due date to compare with incoming purchases.',
};

export function PurchaseTimingNotice({ supply }: { supply: PlanningSupplyEvidence[] }) {
  const reasons = new Set(
    supply.flatMap((line) =>
      (line.timing_warnings ?? []).flatMap((warning) => warning.reason_codes),
    ),
  );
  if (reasons.size === 0) return null;

  return (
    <div className="mt-3 rounded bg-warning/10 px-2 py-1.5 text-xs text-warning">
      <p className="font-semibold">Check incoming delivery dates</p>
      {Object.entries(warningMessages)
        .filter(([code]) => reasons.has(code))
        .map(([code, message]) => (
          <p key={code}>{message}</p>
        ))}
      <p>To Make includes open purchase balances; confirm delivery timing separately.</p>
    </div>
  );
}
