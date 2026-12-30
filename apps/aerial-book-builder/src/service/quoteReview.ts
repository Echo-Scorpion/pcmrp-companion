import Big from 'big.js';
import type {
  QuoteDetail,
  QuoteFollowUp,
  QuoteLine,
  QuoteReply,
  QuoteSpecification,
  QuoteSupplier,
} from './generated/types.gen';
import { today } from './purchaseProjection';
import type { SupplierGroup } from './quoteGroups';
import { quoteDecimal } from './supplierQuoteSeed';

export function specText(spec?: QuoteSpecification | null) {
  return spec ? `${spec.document} · Rev ${spec.revision}` : '';
}

export function validSpec(spec: QuoteSpecification) {
  return (
    /^[a-zA-Z0-9][a-zA-Z0-9 _().-]{0,79}$/.test(spec.document.trim()) &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,31}$/.test(spec.revision.trim())
  );
}

export function recipients(groups: SupplierGroup[], line: QuoteLine) {
  return groups.flatMap((group) =>
    group.lines.some((l) => l.part_number === line.part_number) ? group.suppliers : [],
  );
}

export function reviewed(line: QuoteLine, suppliers: QuoteSupplier[]) {
  return (
    suppliers.length > 0 &&
    line.reviewed_for?.length === suppliers.length &&
    suppliers.every((s) => line.reviewed_for?.includes(s.supplier_id))
  );
}

export function requestIssue(groups: SupplierGroup[], followUp?: QuoteFollowUp | null) {
  if (followUp && (!followUp.response_due || !followUp.owner.trim()))
    return 'Set a response date and follow-up owner together.';
  for (const line of new Set(groups.flatMap((g) => g.lines))) {
    const { part_number: part, specification, needs = [] } = line;
    if (specification && !validSpec(specification))
      return `${part} needs a document number and revision. Use a reference without a file path.`;
    if (specification && !reviewed(line, recipients(groups, line)))
      return `Review the specification for each recipient of ${part}.`;
    const dates = new Set<string>();
    let total = Big(0);
    for (const need of needs) {
      const quantity = quoteDecimal(need.quantity, true);
      if (!need.need_by || !quantity)
        return `Enter a date and a positive stock quantity for ${part}.`;
      if (dates.has(need.need_by)) return `Combine ${part} quantities for the same date.`;
      dates.add(need.need_by);
      total = total.plus(quantity);
    }
    if (total.gt(quoteDecimal(line.quantity, true) ?? '0'))
      return `Dated quantities exceed the request for ${part}.`;
  }
  return '';
}

export function reviewLine(line: QuoteLine, suppliers: QuoteSupplier[]): QuoteLine {
  const { specification, needs } = line;
  return {
    ...line,
    quantity: quoteDecimal(line.quantity, true)!,
    stock_unit: line.stock_unit.trim(),
    specification: specification
      ? { document: specification.document.trim(), revision: specification.revision.trim() }
      : undefined,
    reviewed_for: specification
      ? suppliers.map((s) => s.supplier_id).filter((id) => line.reviewed_for?.includes(id))
      : undefined,
    needs: needs?.length
      ? needs
          .map((need) => ({ ...need, quantity: quoteDecimal(need.quantity, true)! }))
          .sort((a, b) => a.need_by.localeCompare(b.need_by))
      : undefined,
  };
}

export function activityFor(request: QuoteDetail, part: string, supplier: string) {
  return request.activities?.find((a) => a.part_number === part && a.supplier_id === supplier);
}

export function responseState(request: QuoteDetail, supplier: string, asOf = today()) {
  const open: string[] = [];
  let declined = 0,
    priced = 0,
    counters = 0,
    mismatch = 0;
  for (const { part_number } of request.lines) {
    const event = activityFor(request, part_number, supplier);
    if (event?.kind === 'decline') {
      declined++;
      continue;
    }
    const offer = request.replies.find(
      (r) => r.supplier_id === supplier && r.part_number === part_number,
    );
    if (offer?.award_block) mismatch++;
    else if (offer) priced++;
    if (event?.kind === 'counter') counters++;
    if (!offer || offer.award_block || event) open.push(part_number);
  }
  const label =
    declined === request.lines.length
      ? 'Declined'
      : mismatch
        ? 'Check revision'
        : counters
          ? 'Counteroffer pending'
          : open.length
            ? priced || declined
              ? 'Incomplete'
              : 'Awaiting reply'
            : declined
              ? 'Partial · rest declined'
              : 'Complete';
  return {
    label,
    open,
    priced,
    declined,
    overdue: open.length > 0 && !!request.follow_up && request.follow_up.response_due < asOf,
  };
}

export function coverage(line: QuoteLine, offer: QuoteReply, asOf = today()) {
  if (!line.needs?.length || offer.award_block) return null;
  let arrival = offer.arrival_date ?? null;
  let assumption = arrival ? 'Supplier estimate' : 'Arrival unknown';
  if (!arrival && offer.lead_days != null) {
    const estimate = new Date(asOf + 'T12:00:00Z');
    estimate.setUTCDate(estimate.getUTCDate() + offer.lead_days);
    arrival = estimate.toISOString().slice(0, 10);
    assumption = `${asOf} + ${offer.lead_days} calendar days`;
  }
  let undated = Big(line.quantity),
    late = Big(0);
  const dates = [...line.needs]
    .sort((a, b) => a.need_by.localeCompare(b.need_by))
    .map((need) => {
      undated = undated.minus(need.quantity);
      const atRisk = arrival ? arrival > need.need_by : null;
      if (atRisk) late = late.plus(need.quantity);
      return { ...need, atRisk };
    });
  return {
    arrival,
    assumption,
    atRisk: arrival ? late.toFixed() : null,
    undated: undated.toFixed(),
    dates,
  };
}
