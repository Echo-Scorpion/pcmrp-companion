import { compileSearch } from '../lib/search';
import Big from 'big.js';
import type { ReportTableBody, ReportTableRow } from './generated/types.gen';

export type UnitType = NonNullable<ReportTableBody['unit_types']>[number];

// Order numbers supplied by the picker can contain commas. Preserve their identity
// when the user adds a line to an existing selection or edits a saved calculation.
export function formatReportEntries(values: readonly string[]) {
  return values
    .map((value) => (/[",]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value))
    .join(', ');
}

function reportEntries(text: string) {
  const parts: string[] = [];
  let token = '',
    quoted = false,
    closed = false;
  for (let i = 0; i < text.length; i++) {
    const character = text[i];
    if (quoted) {
      if (character !== '"') token += character;
      else if (text[i + 1] === '"') {
        token += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (character === ',' || character === '\n') {
      parts.push(token);
      token = '';
      closed = false;
    } else if (closed) {
      if (character.trim()) throw new Error('Use a comma or a new line after a quoted number.');
    } else if (character === '"' && !token.trim()) {
      quoted = true;
      token = '';
    } else token += character;
  }
  if (quoted) throw new Error('Close the quote around this number.');
  return [...parts, token];
}

export function editableReport(
  scope: Pick<ReportTableBody, 'aerials' | 'sales_order' | 'unit_types'>,
) {
  const orders = scope.sales_order ?? [],
    roots = scope.aerials ?? [];
  // Some historical requests combined both axes. A single editor cannot represent that.
  if (!!orders.length === !!roots.length) return null;
  const mode: 'sales' | 'roots' = orders.length ? 'sales' : 'roots';
  return {
    mode,
    text: formatReportEntries(orders.length ? orders : roots),
    types: [...(scope.unit_types ?? [])],
  };
}

function reportTypeKey(type: string) {
  const value = type.trim().toUpperCase();
  return value === 'SUB_ASSEMBLY' ? 'SUB ASSEMBLY' : value;
}

export function reportTypes(items: readonly ReportTableRow[]) {
  const choices = new Map<string, string>();
  for (const { ticket_type: type } of items) {
    const key = reportTypeKey(type);
    if (!choices.has(key)) choices.set(key, type);
  }
  return [...choices.values()].sort();
}

/** Add only the published values of the visible rows. Planning stays on the service. */
export function reportTotals(rows: readonly ReportTableRow[]) {
  let required = new Big(0);
  let onHand = new Big(0);
  let toMake = new Big(0);
  for (const row of rows) {
    required = required.plus(row.qty_required);
    onHand = onHand.plus(row.on_hand);
    toMake = toMake.plus(row.net_needed);
  }
  return { required: required.toFixed(), onHand: onHand.toFixed(), toMake: toMake.toFixed() };
}

export function reportScope(
  mode: 'sales' | 'roots',
  input: string | readonly string[],
  unitTypes: UnitType[],
) {
  const parts = [
    ...new Set(
      (typeof input === 'string' ? reportEntries(input) : input)
        .map((item) => (mode === 'roots' ? item.trim().toUpperCase() : item.trim()))
        .filter(Boolean),
    ),
  ];
  if (
    !parts.length ||
    parts.length > 500 ||
    parts.some(
      (item) =>
        Array.from(item).length > 256 || Array.from(item).some((char) => char.charCodeAt(0) < 32),
    )
  ) {
    throw new Error(
      'Enter between 1 and 500 Sales Orders or root parts, separated by commas or new lines.',
    );
  }
  return {
    sales_order: mode === 'sales' ? parts : [],
    aerials: mode === 'roots' ? parts : [],
    unit_types: [...unitTypes],
  };
}
export function reportRows(
  items: readonly ReportTableRow[],
  search: string,
  needsOnly: boolean,
  types: readonly string[],
) {
  const matches = compileSearch(search);
  const selected = new Set(types.map(reportTypeKey));
  return items.filter(
    (item) =>
      (!needsOnly || item.net_needed > 0) &&
      (!selected.size || selected.has(reportTypeKey(item.ticket_type))) &&
      matches(item.part_number, item.description),
  );
}
