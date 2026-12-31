import { uiText, type UiText, type UiKey } from './interfaceLanguage';
import { appearanceProblem } from './kanbanAppearance';
import { formatUi } from './interfaceLanguage/issue';
import type { Card, KanbanLayout, KanbanSize, KanbanTarget, ReleasedCard } from './kanbanClient';
import { codeGrid } from './kanbanCards';

// Reprinting a released ticket always uses its saved language, including
// the English default for older versions without an explicit choice.
export function ticketLanguage(card: Card) {
  const language = card.design?.print_language ?? 'en';
  return { language, t: uiText(language) };
}

export const sizes: Record<KanbanSize, UiKey> = {
  credit: 'Credit card · 85.6 × 53.98 mm',
  a6: 'A6 · 148 × 105 mm',
  a5: 'A5 · 148 × 210 mm',
  a4: 'A4 · 210 × 297 mm',
  compact: 'Compact · 3.65 × 2.4 in',
  standard: 'Standard · 5 × 3.25 in',
  large: 'Large · 7.35 × 4.9 in',
};
export const layouts: Record<KanbanLayout, UiKey> = {
  both: 'Pull cards and matching bin labels',
  pull: 'Pull cards',
  bin: 'Bin labels',
  first: 'First bin only',
  second: 'Second bin only',
  back: 'Order log backs',
};
export const capacity: Record<KanbanSize, number> = {
  credit: 8,
  a6: 2,
  a5: 1,
  a4: 1,
  compact: 8,
  standard: 3,
  large: 2,
};
export type SheetOptions = {
  rows: ReleasedCard[];
  size: KanbanSize;
  template: KanbanLayout;
  pencil?: boolean;
  cutLines?: boolean;
  paper?: 'a4' | 'letter';
  copies?: number;
  target?: 'card' | KanbanTarget;
  secondary?: KanbanTarget;
};
type Label = {
  row: ReleasedCard;
  target: KanbanTarget;
  secondary?: KanbanTarget;
  bin?: string;
  back?: boolean;
  pencil?: boolean;
};

// Each Code 39 character has five bars and four spaces. Three elements are wide.
// The start and stop asterisks and each narrow inter-character gap are required.
function intact39(value: string, pattern: string) {
  const symbols = pattern.split('i');
  return (
    symbols.length === value.length + 2 &&
    symbols[0] === 'bSbsBsBsb' &&
    symbols.at(-1) === symbols[0] &&
    symbols.every(
      (symbol) => /^(?:[bB][sS]){4}[bB]$/.test(symbol) && symbol.match(/[BS]/g)?.length === 3,
    )
  );
}

export function printLabels({
  rows,
  template,
  copies = 1,
  pencil,
  target = 'card',
  secondary,
}: SheetOptions) {
  const labels: Label[] = [];
  for (const row of rows) {
    const { card } = row;
    const choice = target === 'card' ? (card.design?.qr_target ?? 'refill') : target;
    for (let i = 0; i < copies; i++) {
      if (template === 'both' || template === 'pull' || template === 'back')
        labels.push({
          row,
          back: template === 'back',
          target: choice,
          secondary: template === 'back' ? secondary : undefined,
          pencil: pencil ?? card.design?.template === 'write_on',
        });
      // A paired bin always carries the same refill key. The pull card may use an SOP or supplier code.
      const binTarget: KanbanTarget = target === 'card' ? 'refill' : target;
      if (['both', 'bin', 'first'].includes(template))
        labels.push({ row, bin: card.bin, target: binTarget });
      if (['both', 'bin', 'second'].includes(template) && card.second_bin)
        labels.push({ row, bin: card.second_bin, target: binTarget });
    }
  }
  return labels;
}
export function printProblem(options: SheetOptions, t: UiText = (key) => key) {
  for (const { card } of options.rows) {
    const error = appearanceProblem(card.design);
    if (error) return card.card_id + ' · ' + t(error);
  }
  if (options.template === 'second' && options.rows.some(({ card }) => !card.second_bin))
    return t('Choose cards with two bins to replace only the second label.');
  if (
    (options.copies ?? 1) < 1 ||
    !Number.isInteger(options.copies ?? 1) ||
    (options.copies ?? 1) > 10
  )
    return t('Enter 1 to 10 copies.');
  const labels = printLabels(options);
  if (labels.length > 150)
    return t('Print up to 150 pieces at a time. Select fewer cards or copies.');
  const unready = labels.find(({ row, bin, back }) => {
    const design = row.card.design;
    const visible = bin
      ? design?.barcode_on_bins
      : back || !['credit', 'compact'].includes(options.size);
    if (!visible) return false;
    const pattern = row.barcode_pattern ?? '';
    if (design?.code128) {
      return !/^(?:BaAbAd|BaAbCb|BaAdAb)(?:(?:[A-D][a-d]){3}){2,30}BcCaAaB$/.test(pattern);
    }
    return design?.barcode ? !intact39(design.barcode, pattern) : !!bin;
  });
  if (unready)
    return formatUi(t('Card {id} needs a current barcode. Refresh before printing.'), {
      id: unready.row.card.card_id,
    });
  const same = labels.find(({ target, secondary }) => target === secondary);
  if (same)
    return formatUi(
      t('Card {id} needs two different QR actions. Change either action or leave the second off.'),
      { id: same.row.card.card_id },
    );
  const missing = labels.find(
    ({ row, target, secondary }) =>
      !codeGrid(row, target)?.length || (secondary && !codeGrid(row, secondary)?.length),
  );
  if (missing)
    return formatUi(t('Card {id} has no code for that action. Choose Refill or update the card.'), {
      id: missing.row.card.card_id,
    });
  return '';
}
