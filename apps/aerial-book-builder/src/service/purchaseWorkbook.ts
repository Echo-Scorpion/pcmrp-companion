import { excelDecimal, orderAmountCells, orderAmountColumns } from './purchaseDecimal';
import { receiverArchive, receiverPacket } from './receiverEvidence';
import { ExcelExportProblem, type ExcelSheet, type ExcelWorkbook } from './excelWorkbook';
import { promiseTiming } from './purchasePromises';
import type {
  BuyerReportQuery,
  BuyerReportResponse,
  PurchaseActivity,
  PurchaseOrder,
  QuoteDetail,
} from './generated/types.gen';
import {
  currentReply,
  orderLabel,
  purchaseDateReview,
  statusLabel,
  unitPrice,
} from './purchaseProjection';
import { bidsFor } from './quoteComparison';
import { specText } from './quoteReview';

export { excelDecimal };

export function quoteWorkbook(request: QuoteDetail, supplierId?: string): ExcelWorkbook {
  const totals = request.supplier_totals.filter(
    (row) => supplierId === undefined || row.supplier_id === supplierId,
  );
  const replies = (part: QuoteDetail['lines'][number]) =>
    bidsFor(request, part).filter(
      ({ supplier }) => supplierId === undefined || supplier.supplier_id === supplierId,
    );
  return {
    name: 'RFQ ' + request.request_id,
    sheets: [
      {
        name: 'Supplier comparison',
        columns: [
          'RFQ',
          'Part',
          'Description',
          'Demand',
          'Stock unit',
          'Supplier ID',
          'Supplier',
          'Status',
          'Currency',
          'Price',
          'Price basis',
          'Units per pack',
          'Discount %',
          'Tax %',
          'Minimum purchase units',
          'Payment terms',
          'Net per stock unit (display)',
          'Order units',
          'Extended amount',
          'Lead days',
          'Valid through',
          'Reference',
          'Reply revision',
          'Response due',
          'Requested specification',
          'Quoted specification',
          'Build needs (stock units)',
          'Estimated arrival',
          'Arrival assumption',
          'Stock at risk by need date',
          'Undated stock demand',
          'Stock quantity',
          'Excess stock',
          'Delivered line total',
          'Delivery cost review',
        ],
        rows: request.lines.flatMap((part) =>
          replies(part).map(
            ({ requestId, line, supplier, reply: r, amounts, activity, coverage, comparable }) => {
              return [
                requestId,
                line.part_number,
                line.description,
                excelDecimal(line.quantity),
                line.stock_unit,
                supplier.supplier_id,
                supplier.name,
                activity?.kind === 'decline'
                  ? 'Declined'
                  : !r
                    ? 'Awaiting quote'
                    : r.award_block
                      ? 'Check specification'
                      : !currentReply(r)
                        ? 'Expired'
                        : activity?.kind === 'counter'
                          ? 'Quoted · counteroffer pending'
                          : 'Quoted',
                r?.currency ?? null,
                excelDecimal(r?.price),
                r?.price_basis ?? null,
                excelDecimal(r?.units_per_pack),
                excelDecimal(r?.discount_percent),
                excelDecimal(r?.tax_percent),
                excelDecimal(r?.minimum_units),
                r?.payment_terms ?? null,
                r && !r.award_block ? unitPrice(r) : null,
                excelDecimal(r?.award_block ? null : r?.order_units),
                excelDecimal(r?.award_block ? null : r?.quoted_total),
                r?.lead_days ?? null,
                r?.valid_until ?? null,
                r?.reference ?? null,
                r?.revision ?? null,
                request.follow_up?.response_due ?? null,
                specText(line.specification) || null,
                specText(r?.specification) || null,
                (comparable ? part : line).needs
                  ?.map((n) => n.quantity + ' by ' + n.need_by)
                  .join(' · ') ?? null,
                coverage?.arrival ?? r?.arrival_date ?? null,
                coverage?.assumption ?? (r?.arrival_date ? 'Supplier estimate' : null),
                excelDecimal(coverage?.atRisk),
                excelDecimal(coverage?.undated),
                excelDecimal(amounts?.stock),
                excelDecimal(amounts?.excess),
                excelDecimal(amounts?.delivered),
                amounts?.review ?? null,
              ];
            },
          ),
        ),
      },
      ...(totals.length
        ? [
            {
              name: 'Supplier totals',
              columns: [
                'RFQ',
                'Supplier ID',
                'Supplier',
                'Currency',
                'Parts quoted',
                'Parts requested',
                'Merchandise subtotal',
                'Freight',
                'Setup charge',
                'Tax',
                'Delivered total',
                'Expired prices',
              ],
              rows: totals.map((group) => [
                request.request_id,
                group.supplier_id,
                request.suppliers.find((v) => v.supplier_id === group.supplier_id)?.name ?? null,
                group.currency,
                group.quoted_lines,
                group.total_lines,
                excelDecimal(group.quoted_total),
                excelDecimal(group.freight),
                excelDecimal(group.lot_charge),
                excelDecimal(group.tax),
                excelDecimal(group.delivered_total),
                request.replies.filter(
                  (reply) =>
                    reply.supplier_id === group.supplier_id &&
                    reply.currency === group.currency &&
                    !reply.award_block &&
                    !currentReply(reply),
                ).length,
              ]),
            },
          ]
        : []),
    ],
  };
}

function confirmationSheet(
  order: PurchaseOrder,
  confirmation: NonNullable<PurchaseOrder['confirmation']>,
): ExcelSheet {
  return {
    name: 'Supplier confirmation',
    columns: [
      'Issued revision',
      'Reference',
      'Acknowledged',
      'Tracking',
      'Part',
      'Requested',
      'Promised',
      'Stock unit',
      'Promised stock',
      'Total promised',
      'Late when promised',
      'Open now',
      'Late open stock',
      'Line timing',
    ],
    rows: (order.issued_document ?? order.document).lines.flatMap((line) => {
      const timing = promiseTiming(order, line.line_id);
      const deliveries = timing.portions.length
        ? timing.portions
        : [{ promised_date: timing.promised, stock_quantity: null }];
      // A line balance appears once so buyers can total the column across deliveries.
      return deliveries.map((delivery, index) => [
        order.issued_revision,
        confirmation.reference,
        confirmation.acknowledged_on,
        confirmation.tracking ?? '',
        line.part_number,
        timing.requested,
        delivery.promised_date,
        line.stock_unit,
        excelDecimal(delivery.stock_quantity),
        index ? null : excelDecimal(timing.total),
        index ? null : excelDecimal(timing.lateAtConfirmation),
        index ? null : excelDecimal(timing.open),
        index ? null : excelDecimal(timing.late),
        index ? null : timing.status,
      ]);
    }),
  };
}

export function orderWorkbook(order: PurchaseOrder): ExcelWorkbook {
  const d = order.document;
  return {
    name: orderLabel(order),
    sheets: [
      {
        name: 'Order',
        columns: [
          'Order',
          'Revision',
          'Status',
          'Supplier ID',
          'Supplier',
          'Terms',
          'Ship to',
          'Reference',
          'Requested',
          'Currency',
          ...orderAmountColumns,
          'Notes',
        ],
        rows: [
          [
            orderLabel(order),
            order.revision,
            statusLabel[order.status],
            d.supplier_id,
            d.supplier_name,
            d.terms ?? '',
            d.ship_to ?? '',
            d.reference ?? '',
            d.delivery_date ?? null,
            d.currency,
            ...orderAmountCells(d),
            d.notes ?? '',
          ],
        ],
      },
      {
        name: 'Lines',
        columns: [
          'Part',
          'Description',
          'RFQ',
          'Supplier reference',
          'Reply revision',
          'Order units',
          'Unit',
          'Pack size',
          'Stock qty',
          'Stock unit',
          'Price',
          'Currency',
          'Amount',
          'Expected',
          'Usable',
          'Inspection',
          'Returned',
          'Open',
          'Cancelled',
          'Discount %',
          'Tax %',
          'Supplier item',
          'Catalog terms',
          'Catalog lead days',
          'Catalog currency',
          'Catalog price date',
          'Catalog generation',
        ],
        rows: d.lines.map((l) => {
          const b = order.balances.find((item) => item.line_id === l.line_id);
          return [
            l.part_number,
            l.description,
            l.request_id,
            l.offer.reference ?? null,
            l.offer.revision,
            excelDecimal(l.purchase_quantity),
            l.purchase_unit,
            excelDecimal(l.units_per_purchase),
            excelDecimal(l.stock_quantity),
            l.stock_unit,
            excelDecimal(l.offer.price),
            l.offer.currency,
            excelDecimal(l.amount),
            l.expected_date,
            excelDecimal(b?.usable_quantity),
            excelDecimal(b?.held_quantity),
            excelDecimal(b?.rejected_quantity),
            order.po_number && order.status !== 'cancelled' ? excelDecimal(b?.open_quantity) : null,
            order.status === 'cancelled' ? excelDecimal(b?.open_quantity) : null,
            excelDecimal(l.offer.discount_percent),
            excelDecimal(l.offer.tax_percent),
            l.catalog?.vendor_part_number ?? null,
            l.catalog?.payment_terms ?? null,
            excelDecimal(l.catalog?.lead_time_days),
            l.catalog?.currency ?? null,
            l.catalog?.price_date ?? null,
            l.catalog?.generation_id ?? null,
          ];
        }),
      },
      {
        name: 'History',
        columns: ['Revision', 'Event', 'Status', 'By', 'Recorded at', 'Reason'],
        rows: order.history.map((item) => [
          item.revision,
          item.action,
          statusLabel[item.status],
          item.actor,
          item.recorded_at,
          item.reason,
        ]),
      },
      ...(order.receipts.length ? receiverArchive(receiverPacket(order)) : []),
      ...(order.freight_summary?.invoices?.length
        ? [
            {
              name: 'Freight invoices',
              columns: [
                'Invoice',
                'Receivers',
                'Currency',
                'Assigned',
                'Billed',
                'Difference',
                'Check',
                'PO revision',
              ],
              rows: order.freight_summary.invoices.map((bill) => [
                bill.reference,
                bill.receivers.join(', '),
                order.document.currency,
                excelDecimal(bill.assigned),
                excelDecimal(bill.amount),
                excelDecimal(bill.difference),
                bill.difference === '0.00' ? 'Matched' : 'Review',
                bill.revision,
              ]),
            },
          ]
        : []),
      ...(order.confirmation ? [confirmationSheet(order, order.confirmation)] : []),
      ...(order.issued_document
        ? [
            {
              name: 'Issued balance',
              columns: [
                'PO',
                'Issued revision',
                'Part',
                'Stock unit',
                'Issued qty',
                'Open',
                'Requested',
                'Price',
                'Currency',
              ],
              rows: order.issued_document.lines.map((line) => [
                order.po_number,
                order.issued_revision,
                line.part_number,
                line.stock_unit,
                excelDecimal(line.stock_quantity),
                excelDecimal(
                  order.balances.find((entry) => entry.line_id === line.line_id)?.open_quantity,
                ),
                line.expected_date,
                excelDecimal(line.offer.price),
                line.offer.currency,
              ]),
            },
          ]
        : []),
      ...(order.agreement
        ? [
            {
              name: 'Release balance',
              columns: [
                'Agreement',
                'Part',
                'Stock unit',
                'Limit',
                'Issued',
                'Pending',
                'Available',
              ],
              rows: order.agreement.balances.map((line) => {
                const current = d.lines.find((item) => item.part_number === line.part_number);
                return [
                  d.related_document ?? null,
                  line.part_number,
                  current?.stock_unit ?? null,
                  excelDecimal(current?.stock_quantity),
                  excelDecimal(line.committed),
                  excelDecimal(line.reserved),
                  excelDecimal(line.remaining),
                ];
              }),
            },
          ]
        : []),
    ],
  };
}

// Optional columns stay blank for older captures. A signed REJQTY is a separate
// source fact. The purchasing service has already calculated open stock.
export function activityWorkbook(
  items: PurchaseActivity[],
  scope: string,
  { query, snapshot }: { query: BuyerReportQuery; snapshot: BuyerReportResponse },
): ExcelWorkbook {
  if (!snapshot.result.captured || items.length !== snapshot.result.total)
    throw new ExcelExportProblem('Refresh the buyer report before exporting all selected rows.');
  const groups = new Map<
    string,
    {
      supplier: string;
      name: string;
      orders: Set<string>;
      lines: number;
      open: number;
      partial: number;
      late: number;
      undated: number;
      next: string | null;
    }
  >();
  const descriptions = items.some((item) => item.inventory_description);
  for (const item of items) {
    const key = JSON.stringify([item.supplier_id, item.supplier_name]);
    const group = groups.get(key) ?? {
      supplier: item.supplier_id,
      name: item.supplier_name,
      orders: new Set<string>(),
      lines: 0,
      open: 0,
      partial: 0,
      late: 0,
      undated: 0,
      next: null,
    };
    group.lines++;
    if (item.po_number) group.orders.add(item.po_number);
    if (item.status === 'open' || item.status === 'partial') {
      group.open++;
      if (item.status === 'partial') group.partial++;
      if (item.late) group.late++;
      if (!item.due_date) group.undated++;
      else if (!group.next || item.due_date < group.next) group.next = item.due_date;
    }
    groups.set(key, group);
  }
  return {
    name: 'Buyer report - ' + scope,
    sheets: [
      {
        name: 'Purchase activity',
        columns: [
          'PO',
          'Item',
          'PO date',
          'Supplier ID',
          'Supplier',
          'Part',
          'Status',
          'Due',
          'Late',
          'Ordered',
          'Received',
          'Order unit',
          'Open in stock units',
          'Stock unit',
          'Last receipt',
          'Unit cost',
          'Currency',
          'Alternate currency',
          'Terms',
          'Rejected in order units',
          'Related SO or contract',
          'Original required date',
          'Original ship date',
          'Revised ship date',
          'PO acknowledged',
          'Freight',
          'Discount %',
          'Tax %',
          'Date review',
          ...(descriptions ? ['Inventory description'] : []),
        ],
        rows: items.map((line) => [
          line.po_number,
          line.item_number,
          line.order_date,
          line.supplier_id,
          line.supplier_name,
          line.part_number,
          line.status,
          line.due_date,
          line.late ? 'Yes' : 'No',
          excelDecimal(line.ordered),
          excelDecimal(line.received),
          line.unit,
          excelDecimal(line.stock_open),
          line.stock_unit,
          line.last_receipt,
          excelDecimal(line.cost),
          line.currency,
          line.alternate_currency,
          line.terms,
          excelDecimal(line.rejected),
          line.related_document ?? null,
          line.original_required ?? null,
          line.original_ship ?? null,
          line.revised_ship ?? null,
          line.acknowledged == null ? null : line.acknowledged ? 'Yes' : 'No',
          excelDecimal(line.freight),
          excelDecimal(line.discount_percent),
          excelDecimal(line.tax_percent),
          purchaseDateReview(line),
          ...(descriptions ? [line.inventory_description ?? null] : []),
        ]),
      },
      {
        name: 'Suppliers',
        columns: [
          'Supplier ID',
          'Supplier',
          'POs',
          'Lines',
          'Open',
          'Partial',
          'Late',
          'No date',
          'Earliest open due',
        ],
        rows: Array.from(groups.values(), (s) => [
          s.supplier,
          s.name,
          s.orders.size,
          s.lines,
          s.open,
          s.partial,
          s.late,
          s.undated,
          s.next,
        ]),
      },
      {
        name: 'Selection',
        columns: ['Field', 'Value'],
        rows: [
          ['Status', scope],
          ['Search', query.search ?? ''],
          ['Part', query.part_number ?? null],
          ['Supplier ID', query.supplier_id ?? null],
          ['Included lines', items.length],
          ['Source loaded', snapshot.freshness.last_load ?? null],
          ['Snapshot', snapshot.generation_id],
          [
            'Source status',
            snapshot.freshness.offline
              ? 'Offline'
              : snapshot.freshness.is_stale
                ? 'Refresh due'
                : 'Current',
          ],
          [
            'Status counts',
            'Partial, late and undated lines can overlap. Counts refer to the selected lines.',
          ],
          [
            'Quantities',
            'Ordered, received and rejected use order units. Open quantities use stock units.',
          ],
          [
            'Pricing',
            'Costs are per order unit. A blank currency is unknown. Alternate currency is a separate source field.',
          ],
          [
            'Dates',
            'Due is the current pc/MRP required date. Late uses that date for open lines even when dates need review. PO acknowledgment confirms the supplier received the order.',
          ],
        ],
      },
    ],
  };
}
