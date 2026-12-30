import type { MouseEvent } from 'react';

const controls =
  'button, a, input, textarea, select, label, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="checkbox"]';

export function isRowControl(target: EventTarget | null) {
  return target instanceof Element && !!target.closest(controls);
}

function plainCell(event: MouseEvent<HTMLElement>) {
  return !event.defaultPrevented && event.button === 0 && !isRowControl(event.target);
}

export function isRowSelectionClick(event: MouseEvent<HTMLElement>) {
  if (!plainCell(event)) return false;
  const selection = event.currentTarget.ownerDocument.getSelection();
  return !selection || selection.isCollapsed || !selection.containsNode(event.currentTarget, true);
}

// Reserve Shift-click for extending the checkbox range, leaving ordinary text dragging native.
export function prepareRowRange(event: MouseEvent<HTMLElement>) {
  if (event.shiftKey && plainCell(event)) event.preventDefault();
}

export function selectedRowCheckbox(event: MouseEvent<HTMLElement>) {
  if (!isRowSelectionClick(event)) return null;
  return event.currentTarget.querySelector<HTMLInputElement>(
    'input[data-row-checkbox]:not(:disabled)',
  );
}
