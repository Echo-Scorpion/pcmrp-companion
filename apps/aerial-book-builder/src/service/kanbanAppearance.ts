import type { KanbanDesign } from './kanbanClient';
import { isLocale } from '../localization/locales';
import { leanLabel } from './leanValues';

export function headerInk(color: string | null | undefined, ink?: string | null) {
  if (!color || !/^#[0-9A-Fa-f]{6}$/.test(color)) return null;
  const channel = (at: number) => {
    const c = Number.parseInt(color.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const y = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  const black = (y + 0.05) / 0.05,
    white = 1.05 / (y + 0.05);
  if (ink === 'black') return black >= 4.5 ? 'black' : null;
  if (ink === 'white') return white >= 4.5 ? 'white' : null;
  if (ink != null) return null;
  return white > black ? 'white' : 'black';
}

export function appearanceProblem(design?: KanbanDesign | null) {
  if (!design) return null;
  const { header_color, header_text_color, custom_field_1, custom_field_2, print_language } =
    design;
  if (print_language != null && !isLocale(print_language)) return 'Print language';
  if (
    (header_color != null || header_text_color != null) &&
    !headerInk(header_color, header_text_color)
  )
    return 'Choose a six-digit header color and readable black or white text.';
  if ([custom_field_1, custom_field_2].some((s) => s != null && !leanLabel(s, 25)))
    return 'Use up to 25 characters for each custom field.';
  return null;
}
