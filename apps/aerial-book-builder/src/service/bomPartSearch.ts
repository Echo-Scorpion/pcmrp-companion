import type { LookupOwner } from './inventoryLookup';
import type { InventoryRow } from './generated/types.gen';

export type BomSearchOwner = LookupOwner;
export type PickedPart = Pick<InventoryRow, 'partno' | 'descript' | 'parttype' | 'purchase_sizing'>;
