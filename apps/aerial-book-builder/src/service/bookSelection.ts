import type { PartType, PrepareBookBody } from './generated/types.gen';
import type { ClipboardEvent } from 'react';
import { validIndividualPart } from './individualIdentity';

export type BookAction =
  | ({ kind: 'prepare' } & Pick<PrepareBookBody, 'aerials' | 'sales_order'>)
  | { kind: 'generate'; preparation_id: string };

export function bookTypeChoices(
  types: readonly Pick<PartType, 'name' | 'is_work_order' | 'show_in_shipout'>[],
  field: 'is_work_order' | 'show_in_shipout',
  saved: Record<string, boolean> | null,
) {
  const choices = new Map(
    Object.entries(saved ?? {}).map(([name, enabled]) => [name.toUpperCase(), enabled]),
  );
  return Object.fromEntries(
    types
      .filter((type) => type[field])
      .map(({ name }) => {
        const key = name.toUpperCase();
        const enabled =
          choices.get(key) ?? (key === 'SUB ASSEMBLY' ? choices.get('SUB_ASSEMBLY') : undefined);
        return [name, enabled ?? true];
      }),
  );
}

// A lost reply belongs to its original order/part selection or retained preparation.
// Section changes and reordered inputs still require recovery of the original request.
export function sameBookAction(a: BookAction, b: BookAction) {
  if (a.kind === 'generate' && b.kind === 'generate') return a.preparation_id === b.preparation_id;
  if (a.kind !== 'prepare' || b.kind !== 'prepare') return false;
  const sales = !!a.sales_order?.length;
  if (sales !== !!b.sales_order?.length) return false;
  const selected = (body: typeof a) =>
    new Set((sales ? body.sales_order : body.aerials)?.map((id) => id.trim().toUpperCase()));
  const left = selected(a);
  const right = selected(b);
  return left.size === right.size && [...left].every((id) => right.has(id));
}

export function bookNumbersText(ids: readonly string[]) {
  return ids
    .map((id) => (/[,\s"]/.test(id) ? '"' + id.replaceAll('"', '""') + '"' : id))
    .join(', ');
}

// A single-line input strips line breaks on paste, joining two spreadsheet
// rows into one number. Replace only the selected span and keep the caret.
export function pasteBookLines(
  event: ClipboardEvent<HTMLInputElement>,
  enter: (text: string) => void,
) {
  const lines = event.clipboardData.getData('text/plain');
  if (!/[\r\n]/.test(lines)) return;
  event.preventDefault();
  const field = event.currentTarget;
  const start = field.selectionStart ?? field.value.length;
  const end = field.selectionEnd ?? start;
  const inserted = lines.replace(/\r\n?|\n/g, ' ');
  const next = field.value.slice(0, start) + inserted + field.value.slice(end);
  enter(next);
  const caret = start + inserted.length;
  requestAnimationFrame(() => {
    if (field.isConnected && field.value === next && field === document.activeElement)
      field.setSelectionRange(caret, caret);
  });
}

// Keep plain space/comma lists fast to enter. Quote a whole identifier when it
// contains a separator. An inch mark inside a plain part number is literal.
export function parseBookNumbers(text: string): { numbers: string[]; error: string | null } {
  const ids = new Set<string>();
  const invalid = (error: string) => ({ numbers: [], error });
  const separator = /[,\s]/;
  for (let i = 0; i < text.length; ) {
    if (separator.test(text[i])) {
      i++;
      continue;
    }
    let value = '';
    if (text[i] === '"') {
      i++;
      for (;;) {
        const end = text.indexOf('"', i);
        if (end < 0) return invalid('Close the quotation marks around the number.');
        value += text.slice(i, end);
        i = end + 1;
        if (text[i] !== '"') break;
        value += '"';
        i++;
      }
      if (i < text.length && !separator.test(text[i]))
        return invalid('Add a space or comma after the closing quotation mark.');
    } else {
      const start = i;
      while (i < text.length && !separator.test(text[i])) i++;
      value = text.slice(start, i);
    }
    const id = value.trim().toUpperCase();
    if (!validIndividualPart(id))
      return invalid('Each number must have 1 to 256 printable characters.');
    ids.add(id);
    if (ids.size > 500) return invalid('Choose up to 500 different numbers.');
  }
  if (!ids.size && text.trim()) return invalid('Enter a number or clear the field.');
  return { numbers: [...ids], error: null };
}
