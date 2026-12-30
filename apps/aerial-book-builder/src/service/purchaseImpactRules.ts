import Big from 'big.js';
import { counter } from '../lib/remoteProtocol';
import type { PurchaseOrder, PurchasePlanningReview } from './generated/types.gen';

function calendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(value);
  return Number.isFinite(day.valueOf()) && day.toISOString().slice(0, 10) === value;
}

function quantity(value: unknown) {
  return typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value);
}

/** When a previously fulfilled item reopens there is no open source row to compare. */
export function reopenedLines(order: PurchaseOrder) {
  if (order.document.change !== 'amend_po' || !order.issued_document) return [];
  const issued = order.issued_document.lines;
  return order.balances.flatMap((balance) => {
    if (!Big(balance.open_quantity).eq(0)) return [];
    const before = issued.find((line) => line.line_id === balance.line_id);
    const after = order.document.lines.find((line) => line.line_id === balance.line_id);
    if (!before || !after) return [];
    const increase = Big(after.stock_quantity).minus(before.stock_quantity);
    return increase.gt(0)
      ? [before.part_number + ' · ' + increase.toFixed() + ' ' + before.stock_unit]
      : [];
  });
}

// Reject a partial reply, including an agreement whose releases changed
// without advancing the agreement itself. The service checks again on action.
export function matchesImpact(order: PurchaseOrder, review: PurchasePlanningReview) {
  const { kind, lines } = review;
  if (
    !Array.isArray(lines) ||
    !counter(review.policy_revision) ||
    !calendarDay(review.business_date)
  )
    return false;
  if (review.matched === false) return (kind === 'change' || kind === 'cancel') && !lines.length;
  if (
    (review.matched != null && review.matched !== true) ||
    !lines.length ||
    new Set(lines.map((line) => line?.part_number)).size !== lines.length
  )
    return false;
  const original = order.issued_document ?? order.document;
  const agreement = order.agreement;
  const cancelled =
    kind === 'cancel' || (kind === 'change' && order.document.change === 'cancel_po');
  try {
    if (kind === 'change' && reopenedLines(order).length) return false;
    const expected =
      kind === 'agreement'
        ? agreement?.balances.length
        : order.balances.filter((row) => Big(row.open_quantity).gt(0)).length +
          (kind === 'change' && !cancelled
            ? order.document.lines.filter(
                (next) => !original.lines.some((old) => old.line_id === next.line_id),
              ).length
            : 0);
    if (expected !== lines.length) return false;
    return lines.every((line) => {
      const issued = original.lines.find((row) => row.part_number === line?.part_number);
      const next = order.document.lines.find((row) => row.part_number === line?.part_number);
      if (
        !line ||
        (issued ?? next)?.stock_unit !== line.stock_unit ||
        !quantity(line.open_before) ||
        !quantity(line.open_after) ||
        (kind !== 'agreement' && line.forecast != null) ||
        !Array.isArray(line.risks) ||
        !Number.isSafeInteger(line.risk_count) ||
        line.risk_count < 0 ||
        line.risks.length !== Math.min(50, line.risk_count) ||
        line.risks.some(
          (risk) =>
            !risk?.demand_id ||
            !risk.root_part ||
            (risk.need_by !== null && !calendarDay(risk.need_by)) ||
            ![risk.short_before, risk.short_after, risk.late_before, risk.late_after].every(
              quantity,
            ),
        ) ||
        new Set(line.risks.map((risk) => risk.demand_id)).size !== line.risks.length
      )
        return false;
      if (kind === 'agreement') {
        const balance = agreement?.balances.find((row) => row.part_number === line.part_number);
        const forecast = line.forecast;
        if (
          !forecast ||
          line.risk_count !== 0 ||
          !calendarDay(forecast.expires) ||
          ![
            forecast.by_expiry,
            forecast.beyond,
            forecast.uncovered,
            forecast.undated,
            forecast.at_risk,
          ].every(quantity)
        )
          return false;
        const used = Big(line.open_before).minus(line.open_after);
        return (
          !!balance &&
          line.open_before === balance.remaining &&
          forecast.issued === balance.committed &&
          forecast.reserved === balance.reserved &&
          forecast.expires === order.document.delivery_date &&
          used.gte(0) &&
          used.plus(forecast.uncovered).eq(forecast.by_expiry) &&
          (forecast.expires >= review.business_date || used.eq(0)) &&
          (forecast.exhausted_on === null ||
            (calendarDay(forecast.exhausted_on) && forecast.exhausted_on <= forecast.expires)) &&
          (Big(forecast.beyond).gt(0)
            ? calendarDay(forecast.first_beyond) && forecast.first_beyond > forecast.expires
            : forecast.first_beyond === null)
        );
      }
      const before = issued
        ? order.balances.find((row) => row.line_id === issued.line_id)?.open_quantity
        : '0';
      if (before === undefined || before !== line.open_before || (issued && !Big(before).gt(0)))
        return false;
      if (kind === 'delivery') return !!issued && line.open_after === before;
      const remaining =
        cancelled || !next
          ? Big(0)
          : Big(next.stock_quantity)
              .minus(issued?.stock_quantity ?? 0)
              .plus(before);
      return remaining.gte(0) && remaining.eq(line.open_after);
    });
  } catch {
    return false;
  }
}
