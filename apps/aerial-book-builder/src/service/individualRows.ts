import { compileSearch } from '../lib/search';
import Big from 'big.js';
import type { IndividualBomNode, ManualWorkOrder } from './generated/types.gen';
import { validIndividualPart } from './individualIdentity';

type Assembly = { partno: string; descript: string | null; parttype: string };
export type ManualItem = ManualWorkOrder & { description: string };
export type { WorkOrderComponentRow as DirectComponent } from './generated/types.gen';

/** Packet order matters. JSON key order and refreshed catalog descriptions do not. */
export function sameManualSelection(
  left: readonly ManualWorkOrder[],
  right: readonly ManualWorkOrder[],
) {
  return (
    left.length === right.length &&
    left.every(
      (item, index) =>
        item.part_number === right[index].part_number && item.qty === right[index].qty,
    )
  );
}

export function assemblyResults<T extends Assembly>(
  rows: readonly T[],
  query: string,
  type: string,
) {
  const matches = compileSearch(query);
  const key = type.toUpperCase();
  return {
    items: rows.filter(
      (row) => (!key || row.parttype.toUpperCase() === key) && matches(row.partno, row.descript),
    ),
  };
}

export function manualQuantity(value: number) {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error('Enter a whole quantity of at least one that can be represented exactly.');
  return value;
}

export function parseManualQuantity(text: string) {
  // A number field can hold a fraction that Number() rounds to an integer.
  const input = text.trim();
  const value = Number(input);
  if (!Number.isSafeInteger(value) || value < 1 || !/^\d*\.?\d+(?:e[+-]?\d+)?$/i.test(input)) {
    return null;
  }
  return new Big(input).eq(value) ? value : null;
}

export function addManualItem(
  items: readonly ManualItem[],
  part: string,
  description: string,
  qty: number,
): ManualItem[] {
  const key = part.trim().toUpperCase();
  if (!validIndividualPart(key)) throw new Error('Select a valid part.');
  manualQuantity(qty);
  const existing = items.find((item) => item.part_number === key);
  if (!existing && items.length >= 500)
    throw new Error('A work-order selection supports up to 500 parts.');
  if (existing) {
    const combined = manualQuantity(existing.qty + qty);
    return items.map((item) => (item.part_number === key ? { ...item, qty: combined } : item));
  }
  return [...items, { part_number: key, description, qty }];
}

export function manualComponentRequirement(
  node: Pick<IndividualBomNode, 'qty_required'>,
  parentQty: number,
) {
  const units = manualQuantity(parentQty);
  return new Big(Number.isFinite(node.qty_required) ? node.qty_required : 0).times(units);
}

export function componentQuantity(
  node: Pick<IndividualBomNode, 'qty_required'>,
  parentQty: number,
) {
  const required = manualComponentRequirement(node, parentQty);
  return required.gt(0) ? manualQuantity(required.round(0, Big.roundUp).toNumber()) : 0;
}
