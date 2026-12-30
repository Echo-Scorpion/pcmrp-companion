import { colors, headings, sourceNames, targetNames } from './kanbanCards';
import type { Card } from './kanbanClient';
import { captionKeys, captions } from './kanbanLabels';
import { toList } from './kanbanMail/presets';
import { interfaceLocales } from '../localization/locales';

function attributes(card: Card) {
  const { supplier, design } = card;
  const labels = design?.headings ?? headings;
  const printed = Object.fromEntries(
    captionKeys.map((key) => [captions[key] + ' label', labels[key]]),
  ) as Record<`${(typeof captions)[keyof typeof captions]} label`, string | undefined | null>;
  return {
    ...printed,
    Status: card.retired ? 'Retired' : 'Active',
    Part: card.part_number,
    Description: card.description,
    Purpose: card.used_for,
    'Stock unit': card.stock_unit,
    Area: card.area,
    Bin: card.bin,
    'Second bin': card.second_bin,
    Trigger: card.trigger,
    Refill: card.refill,
    Method: sourceNames[card.source_kind],
    Source: card.source,
    'Purchase quantity': card.order_quantity,
    'Purchase unit': card.order_unit,
    'Lead days': card.lead_days?.toString(),
    SOP: card.procedure_id,
    'Second SOP': card.second_procedure_id,
    Template: design?.template === 'write_on' ? 'Write-on' : 'Standard',
    'Band color': colors[design?.color ?? 'auto'],
    'Pull QR': targetNames[design?.qr_target ?? 'refill'],
    'Supplier item': design?.item_code,
    'Code 39': design?.barcode,
    'Code 128': design?.code128,
    'Print barcode on bin labels': design?.barcode_on_bins ? '✓' : null,
    'Custom field 1': design?.custom_field_1,
    'Custom field 2': design?.custom_field_2,
    'Print language': design?.print_language && interfaceLocales[design.print_language],
    'Header color': design?.header_color,
    'Header text color':
      design?.header_text_color === 'black'
        ? 'Black'
        : design?.header_text_color === 'white'
          ? 'White'
          : design?.header_color
            ? 'Automatic'
            : null,
    Tags: design?.tags?.join(', '),
    'Trigger label': labels.trigger,
    'Refill label': labels.refill,
    'Source label': labels.source,
    'Purchase label': labels.purchase,
    Email: toList(supplier),
    'Email subject': supplier?.subject,
    'Email message': supplier?.message,
    'Second email': toList(supplier?.second_email),
    'Second email subject': supplier?.second_email?.subject,
    'Second email message': supplier?.second_email?.message,
    'Second CC': supplier?.second_email?.cc?.join(', '),
    'Second BCC': supplier?.second_email?.bcc?.join(', '),
    CC: supplier?.cc?.join(', '),
    BCC: supplier?.bcc?.join(', '),
    'Supplier links': supplier?.links?.join(' · '),
    'Quoted price': supplier?.price,
    Freight: supplier?.carriage,
    Currency: supplier?.currency,
    'Photo description': card.photo?.alt,
  };
}

export function cardDifferences(before: Card | null | undefined, after: Card, changesOnly = true) {
  const previous = before ? attributes(before) : null;
  const next = attributes(after);
  const fields = (Object.keys(next) as (keyof typeof next)[]).filter(
    (k) => (previous?.[k] || next[k]) && (!changesOnly || previous?.[k] !== next[k]),
  );
  return { previous, next, fields };
}
