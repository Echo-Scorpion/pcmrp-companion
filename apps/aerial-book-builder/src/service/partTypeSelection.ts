import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { selectedRowCheckbox } from '../lib/rowSelection';

import { WorkspaceVisitContext } from './workspaceVisit';

const normalizePart = (number: string) => number.trim().toUpperCase();

/** Selection is local to the current editable document. Repeated BOM occurrences share a part. */
export function usePartTypeSelection(scope: string | null, rowOrder?: readonly string[]) {
  const [state, setState] = useState(() => ({ scope, selected: new Map<string, string>() }));
  const visit = useContext(WorkspaceVisitContext);
  useLayoutEffect(() => {
    if (!visit || !scope || scope !== state.scope) return;
    const saved = visit.restoreSelection;
    delete visit.restoreSelection;
    if (saved?.scope === scope) {
      setState(saved);
      return;
    }
    visit.selection = { scope, selected: state.selected };
  }, [visit, scope, state]);
  const anchor = useRef<{
    input: HTMLInputElement;
    part: string;
    list: Element | null;
    order: readonly string[] | undefined;
    scope: string;
    checked: boolean;
  } | null>(null);
  if (scope !== state.scope) setState({ scope, selected: new Map() });
  return useMemo(
    () => ({
      parts: [...state.selected.values()],
      has: (number: string) => state.selected.has(normalizePart(number)),
      toggle: (number: string) => {
        const key = normalizePart(number);
        if (!scope || !key) return;
        setState((previous) => {
          if (previous.scope !== scope) return previous;
          const selected = new Map(previous.selected);
          if (!selected.delete(key)) selected.set(key, number.trim());
          return { scope, selected };
        });
      },
      check: (input: HTMLInputElement, shift: boolean, nextChecked = input.checked) => {
        const number = input.dataset.partNumber;
        if (!scope || !number) return;
        const list = input.closest('[data-part-type-list]');
        const start = anchor.current;
        let numbers = [number];
        let checked = nextChecked;
        let ranged = false;
        if (
          shift &&
          start &&
          start.scope === scope &&
          start.list === list &&
          start.order === rowOrder
        ) {
          // Virtual tables provide their filtered order. BOM trees follow their expanded, rendered occurrences.
          const inputs =
            rowOrder || !list
              ? []
              : Array.from(list.querySelectorAll<HTMLInputElement>('input[data-part-number]:not(:disabled)'));
          const first = rowOrder ? rowOrder.indexOf(start.part) : inputs.indexOf(start.input);
          const last = rowOrder ? rowOrder.indexOf(number) : inputs.indexOf(input);
          if (first >= 0 && last >= 0) {
            const order = rowOrder ?? inputs.map((entry) => entry.dataset.partNumber!);
            numbers = order.slice(Math.min(first, last), Math.max(first, last) + 1);
            checked = start.checked;
            ranged = true;
          }
        }
        if (!ranged)
          anchor.current = { input, part: number, list, order: rowOrder, scope, checked };
        setState((previous) => {
          if (previous.scope !== scope) return previous;
          const selected = new Map(previous.selected);
          for (const part of numbers) {
            const key = normalizePart(part);
            if (checked) selected.set(key, part.trim());
            else selected.delete(key);
          }
          return { scope, selected };
        });
      },
      clear: () => {
        anchor.current = null;
        setState((previous) =>
          previous.scope === scope && previous.selected.size
            ? { scope, selected: new Map() }
            : previous,
        );
      },
      remove: (parts: readonly string[]) => {
        setState((previous) => {
          if (previous.scope !== scope) return previous;
          const selected = new Map(previous.selected);
          for (const part of parts) selected.delete(normalizePart(part));
          return selected.size === previous.selected.size ? previous : { scope, selected };
        });
      },
    }),
    [scope, rowOrder, state.selected],
  );
}

export type PartTypeSelection = ReturnType<typeof usePartTypeSelection>;

export function togglePartRow(event: ReactMouseEvent<HTMLElement>, selection?: PartTypeSelection) {
  if (!selection) return;
  const input = selectedRowCheckbox(event);
  if (input) selection.check(input, event.shiftKey, !input.checked);
}

export { PartTypeCheckbox } from './PartTypeCheckbox';
