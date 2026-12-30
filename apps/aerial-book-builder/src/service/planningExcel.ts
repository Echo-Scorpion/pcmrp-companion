import type { ExcelWorkbook } from './excelWorkbook';
import type { InventoryRow } from './generated/types.gen';
import { replenishmentAction } from './purchasingEvidence';
import type { PurchasingPlan } from './purchasingPlan';
import { latestStart, leadSources } from './planStarts';

export function planningWorkbook(
  board: 'mrp' | 'shortages',
  { plan, rows, filter }: { plan: PurchasingPlan; rows: InventoryRow[]; filter: string },
  partType: (row: InventoryRow) => string,
): ExcelWorkbook {
  const name = board === 'mrp' ? 'Purchasing MRP' : 'Shortages';
  return {
    name,
    sheets: [
      {
        name,
        columns: [
          'Part number',
          'Description',
          'Part type',
          'Action',
          'Stock unit',
          'Order demand',
          'Shelf demand',
          'Eligible on hand',
          'Open PO supply',
          'Supply applied',
          'Short to minimum',
          'Replenish',
          'Minimum',
          'Maximum',
          'Make qty',
          'Buy qty',
          'Purchase unit',
          'Stock per purchase unit',
          'Rounded stock qty',
          'Order multiple',
          'Minimum order',
          'Above maximum',
          'Review reasons',
          'First uncovered need',
          'Latest start (calendar)',
          'Lead days',
          'Lead source',
          'Undated order outstanding',
        ],
        rows: rows.map((row) => {
          const sizing = row.purchase_sizing!;
          const targets = row.stock_targets;
          const sized = sizing.status === 'sized';
          return [
            row.partno,
            row.descript,
            partType(row),
            replenishmentAction(row),
            sizing.stock_unit,
            row.order_demand!,
            row.shelf_demand!,
            row.planning_eligible_on_hand!,
            row.open_purchase_supply,
            row.allocated_supply,
            targets?.shortage_to_minimum ?? row.to_make,
            targets?.replenishment_quantity ?? row.to_make,
            targets?.minimum ?? null,
            targets?.maximum ?? null,
            sizing.status === 'make_in_house' ? row.to_make : null,
            sized ? sizing.purchase_quantity : null,
            sized ? sizing.purchase_unit : null,
            sized ? sizing.stock_per_purchase_unit : null,
            sized ? sizing.rounded_stock_quantity : null,
            sized ? sizing.order_multiple_stock : null,
            sizing.source === 'pcmrp_order_multiple' || sizing.status === 'make_in_house'
              ? null
              : (sizing.standard_order_stock ?? null),
            sizing.above_maximum_stock ?? null,
            sizing.review_reasons.map((reason) => reason.replaceAll('_', ' ')).join(', '),
            row.replenishment_basis?.first_order_need ?? null,
            latestStart(row),
            row.lead_days ?? null,
            leadSources[row.lead_source] ?? null,
            row.replenishment_basis
              ? row.replenishment_basis.has_undated_order
                ? 'Yes'
                : 'No'
              : null,
          ];
        }),
      },
      {
        name: 'Selection',
        columns: ['Field', 'Value'],
        rows: [
          ['Board', name],
          ['Filter', filter],
          ['Parts', rows.length],
          ['Planning date', plan.asOf],
          ['Source captured', plan.freshness.last_load ?? 'Unknown'],
          [
            'Source status',
            plan.freshness.offline
              ? 'Offline copy'
              : plan.freshness.is_stale
                ? 'Older snapshot'
                : 'Connected',
          ],
        ],
      },
    ],
  };
}
