import { maxDuration, maxSteps } from '../limits.mjs';
import { timedSteps } from '../format.mjs';

// Only these public words can appear in generated instructions. The isolated
// observer sends a number for an action and a 3x3 region, never a page label.
export const actions = [
  [[], 'the button', 'Check that the view changes as shown.'],
  [[], 'the link', 'Check that the correct page opens.'],
  [[], 'the tab', 'Check that its panel is visible.'],
  [[], 'the menu item', 'Check the selected option before continuing.'],
  [[], 'the disclosure control', 'Check the details that are shown.'],
  [['Open', 'Abrir'], 'Open', 'Check that the intended item opens.'],
  [['New', 'Nuevo', 'Nueva'], 'New', 'Check that a blank entry is ready.'],
  [['Add', 'Agregar', 'Añadir'], 'Add', 'Confirm that the new item appears once.'],
  [['Edit', 'Editar'], 'Edit', 'Check that you can edit the intended item.'],
  [['Save', 'Guardar'], 'Save', 'Confirm that your changes were saved.'],
  [
    ['Save draft', 'Guardar borrador'],
    'Save draft',
    'Confirm that the draft is saved before leaving.',
  ],
  [['Search', 'Buscar'], 'Search', 'Check that the results match the search.'],
  [['Filter', 'Filtrar'], 'Filter', 'Check the current filters.'],
  [['Apply', 'Aplicar'], 'Apply', 'Verify the change in the updated view.'],
  [['Refresh', 'Actualizar'], 'Refresh', 'Check the refreshed results.'],
  [['Next', 'Siguiente'], 'Next', 'Check the next screen before continuing.'],
  [['Back', 'Atrás'], 'Back', 'Check that the previous screen is visible.'],
  [['Preview', 'Vista previa'], 'Preview', 'Inspect the preview before continuing.'],
  [['Close', 'Cerrar'], 'Close', 'Check that you have returned to the intended view.'],
  [['Cancel', 'Cancelar'], 'Cancel', 'Check that no unintended changes were saved.'],
  [['Expand', 'Expandir'], 'Expand', 'Inspect the details that appear.'],
  [['Collapse', 'Contraer'], 'Collapse', 'Check that the details are hidden.'],
  [['Copy', 'Copiar'], 'Copy', 'Check the copied selection before using it.'],
  [['Download', 'Descargar'], 'Download', 'Check that the expected file is available.'],
  [['Export', 'Exportar'], 'Export', 'Verify the selection before using the export.'],
  [['Print', 'Imprimir'], 'Print', 'Check the preview and destination before printing.'],
];
const regions = [
  'upper left',
  'top center',
  'upper right',
  'middle left',
  'center',
  'middle right',
  'lower left',
  'bottom center',
  'lower right',
];

export function addAction(events, code, at) {
  if (
    !Number.isSafeInteger(code) ||
    code < 0 ||
    code >= actions.length * 9 ||
    !Number.isSafeInteger(at) ||
    at < 0 ||
    at >= maxDuration ||
    events.length >= maxSteps
  )
    return false;
  const last = events.at(-1);
  if (last && (at <= last.at || (code === last.code && at - last.at < 400))) return false;
  events.push({ code, at });
  return true;
}

export function draftSteps(events, duration) {
  const inRange = events.filter(({ at }) => at < duration);
  if (!inRange.length) return [];
  const starts = inRange.map(({ at }, i) =>
    i === 0 ? 0 : Math.ceil((inRange[i - 1].at + at) / 2),
  );
  return timedSteps(starts, duration).map((step, i) => {
    const { code } = inRange[i];
    const [, control, check] = actions[Math.floor(code / 9)];
    const where = regions[code % 9];
    return {
      ...step,
      title: 'Select ' + control + ' · ' + where,
      caption: 'Select ' + control + ' near the ' + where + '. ' + check,
    };
  });
}
