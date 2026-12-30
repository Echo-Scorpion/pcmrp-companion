/**
 * Shared types, constants, and helpers for the Inventory Browser page
 * and its sub-components (InventoryFilters, InventoryTable, InventoryBatchActions).
 */

import { compileSearch } from '../lib/search';
import type { SortDir } from '../components/SortableTable';
export type {
  SortDir,
  NumericFilter,
  ColumnFilterValue as ColumnFilter,
} from '../components/SortableTable';
export { isNumericFilter } from '../components/SortableTable';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

export interface InventoryPart {
  partno: string;
  descript: string;
  parttype: string;
  onhand: number;
  area2qty: number;
  onorder: number;
  avail: number;
  system_demand: number;
  allocated_supply: number;
  open_purchase_supply: number;
  to_make: number;
  locate: string;
  has_drawing?: boolean;
  ltime?: number;
  lead_days?: number;
  lead_source?: 'override' | 'pcmrp' | 'type_default' | 'global_default';
  /** Effective on-hand (snapshot + inventory_transactions). Present when backend computes it. */
  effective_onhand?: number;
}

export type SortField = keyof Pick<
  InventoryPart,
  | 'partno'
  | 'descript'
  | 'parttype'
  | 'onhand'
  | 'area2qty'
  | 'onorder'
  | 'avail'
  | 'to_make'
  | 'locate'
  | 'lead_days'
>;

export type QuickFilter = 'all' | 'in_stock' | 'out_of_stock' | 'obsolete';

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

export const ROW_HEIGHT = 36; // compact rows per spec

export const COLUMNS: {
  key: SortField;
  label: string;
  numeric?: boolean;
  width: string;
  tooltip: string;
}[] = [
  {
    key: 'partno',
    label: 'Part Number',
    width: 'minmax(160px,1.5fr)',
    tooltip: 'Unique identifier for the part',
  },
  {
    key: 'descript',
    label: 'Description',
    width: 'minmax(200px,3fr)',
    tooltip: 'Part description from PCMRP',
  },
  {
    key: 'parttype',
    label: 'Type',
    width: 'minmax(100px,0.8fr)',
    tooltip: 'Part classification (Weld, Fab, Assembly, etc.)',
  },
  {
    key: 'onhand',
    label: 'Stores',
    numeric: true,
    width: 'minmax(80px,0.6fr)',
    tooltip: 'Quantity in Stores (ONHAND)',
  },
  {
    key: 'area2qty',
    label: 'Paint',
    numeric: true,
    width: 'minmax(80px,0.6fr)',
    tooltip: 'Quantity in Paint area (Area 2)',
  },
  {
    key: 'onorder',
    label: 'On Order',
    numeric: true,
    width: 'minmax(80px,0.6fr)',
    tooltip: 'Quantity currently on purchase order',
  },
  {
    key: 'avail',
    label: 'Plan Avail',
    numeric: true,
    width: 'minmax(80px,0.6fr)',
    tooltip: 'Canonical planning-eligible supply remaining after open demand allocation',
  },
  {
    key: 'to_make',
    label: 'To Make',
    numeric: true,
    width: 'minmax(80px,0.6fr)',
    tooltip: 'Canonical shortage remaining after dated supply allocation',
  },
  {
    key: 'locate',
    label: 'Location',
    width: 'minmax(90px,0.8fr)',
    tooltip: 'Storage location in the warehouse',
  },
  {
    key: 'lead_days',
    label: 'Lead',
    numeric: true,
    width: 'minmax(60px,0.4fr)',
    tooltip: 'Lead time in days',
  },
];

export const GRID_TEMPLATE = `36px ${COLUMNS.map((c) => c.width).join(' ')}`;
export const INV_DIFF_FIELDS: (keyof InventoryPart)[] = [
  'onhand',
  'area2qty',
  'onorder',
  'avail',
  'to_make',
];

/** Common warehouse location code -> human-readable label */
export const LOCATION_LABELS: Record<string, string> = {
  RK1A: 'Rack 1A',
  RK1B: 'Rack 1B',
  RK2A: 'Rack 2A',
  RK2B: 'Rack 2B',
  RK3A: 'Rack 3A',
  RK3B: 'Rack 3B',
  RK4A: 'Rack 4A',
  RK4B: 'Rack 4B',
  STLRK: 'Steel Rack',
  ALRK: 'Aluminum Rack',
  OBS: 'Obsolete',
  SHOP: 'Shop Floor',
  RECV: 'Receiving',
  QC: 'Quality Control',
  SHIP: 'Shipping',
  WLD: 'Weld Shop',
  FAB: 'Fabrication',
  PAINT: 'Paint Booth',
  ASSY: 'Assembly',
  YARD: 'Yard Storage',
  OFFSITE: 'Off-Site Storage',
};

export function getLocationLabel(code: string): string | null {
  if (!code) return null;
  return LOCATION_LABELS[code.toUpperCase()] ?? null;
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

export function matchesSearch(part: InventoryPart, q: string): boolean {
  return compileSearch(q)(part.partno, part.descript, part.locate);
}

export function compareField(
  a: InventoryPart,
  b: InventoryPart,
  field: SortField,
  dir: SortDir,
): number {
  const va = a[field];
  const vb = b[field];
  let cmp: number;
  if (typeof va === 'number' && typeof vb === 'number') {
    cmp = va - vb;
  } else {
    cmp = String(va).localeCompare(String(vb));
  }
  return dir === 'asc' ? cmp : -cmp;
}
