import type { UiText } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import type { Field } from './translationReview';

// These identifiers come from sopTranslation.cells and remain the workbook
// and review keys in every language. The source text is never a lookup key.
export function fieldName(value: string, t: UiText): string {
  switch (value) {
    case 'Procedure':
    case 'Title':
    case 'Instruction':
    case 'Expected result':
    case 'Warning':
      return t(value);
  }
  for (const kind of ['Step', 'Heading', 'Detail', 'Media', 'Choice'] as const) {
    if (value.startsWith(kind + ' ') && /^[1-9]\d*$/.test(value.slice(kind.length + 1)))
      return t(kind) + value.slice(kind.length);
  }
  return value;
}

export function fieldPrompt(
  row: Pick<Field, 'step' | 'field' | 'original' | 'required'>,
  t: UiText,
) {
  if (row.step === 'Procedure') return t('Translated title');
  if (row.field === 'Title') return t('Step title');
  if (row.field === 'Warning' && !row.required) return t('Warning (optional)');
  if (row.field.startsWith('Heading '))
    return formatUi(t('Translate “{text}”'), { text: row.original });
  if (row.field.startsWith('Detail '))
    return formatUi(t('Translated detail {index}'), { index: row.field.slice(7) });
  if (row.field.startsWith('Media ')) return t('Translate caption ·') + ' ' + row.original;
  if (row.field.startsWith('Choice ')) return t('Translate choice ·') + ' ' + row.original;
  return fieldName(row.field, t);
}
