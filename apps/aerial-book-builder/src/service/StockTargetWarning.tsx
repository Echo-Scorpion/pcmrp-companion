import type { StockTargets } from './generated/types.gen';

export function StockTargetWarning({ targets }: { targets?: StockTargets | null }) {
  if (targets?.maximum == null || targets.maximum >= targets.minimum) return null;
  return (
    <span className="block text-xs whitespace-normal text-warning">Maximum below minimum</span>
  );
}
