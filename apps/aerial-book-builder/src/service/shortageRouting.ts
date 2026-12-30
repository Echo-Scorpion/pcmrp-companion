import type { InventoryRow, PartType } from './generated/types.gen';
import { partDestinationLabels } from './workspacePages';

export const shortageDestinationLabels = partDestinationLabels;

type BoardPreferences = Pick<
  PartType,
  'show_in_mrp' | 'show_in_shortages' | 'shortage_destination'
>;

export function visibleOnBoard(type: BoardPreferences | undefined, board: 'mrp' | 'shortages') {
  return (board === 'mrp' ? type?.show_in_mrp : type?.show_in_shortages) ?? true;
}

export type BoardTypeFilter = { name: string; fromShortcut?: boolean };

export function reconcileBoardFilters(
  selected: BoardTypeFilter[],
  palette: readonly (BoardPreferences & { name: string })[],
  board: 'mrp' | 'shortages',
) {
  if (!selected.length) return selected;
  // A local filter has no button once the new policy hides its type. A saved
  // shortcut must stay scoped, even when none of its types are available.
  const hidden = new Set(
    palette
      .filter((type) => !visibleOnBoard(type, board))
      .map((type) => type.name.trim().toUpperCase()),
  );
  const kept = selected.filter(
    ({ name, fromShortcut }) => fromShortcut || !hidden.has(name.trim().toUpperCase()),
  );
  return kept.length === selected.length ? selected : kept;
}

export function shortageDestination(
  type: BoardPreferences | undefined,
  row: InventoryRow,
): keyof typeof partDestinationLabels {
  return destinationForSizing(type, row.purchase_sizing?.status);
}

export function destinationForSizing(
  type: BoardPreferences | undefined,
  status: NonNullable<InventoryRow['purchase_sizing']>['status'] | undefined,
): keyof typeof partDestinationLabels {
  const destination = type?.shortage_destination;
  if (destination && destination !== 'auto' && Object.hasOwn(partDestinationLabels, destination))
    return destination;
  switch (status) {
    case 'make_in_house':
      return 'work-orders';
    case 'sized':
    case 'unknown_pack':
    case 'review_units':
      return 'mrp';
    default:
      return 'inventory';
  }
}
