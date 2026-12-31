import type { UiText, UiKey } from './interfaceLanguage';
import { formatUi, UiFailure } from './interfaceLanguage/issue';
import type { LeanVersion, RefillEvent } from './generated/types.gen';
import type {
  Card as KanbanCard,
  CardQuery,
  KanbanChange as CardChange,
  ReleasedCard as CardView,
  KanbanPatch,
  KanbanHeadings,
  KanbanSupplier,
  KanbanTarget,
} from './kanbanClient';
import { counter } from '../lib/remoteProtocol';
import { refillProgress, stockAmount as amount } from './kanbanProgress';
import { leanId, leanCode, leanIdHint, leanLabel } from './leanValues';
import { appearanceProblem } from './kanbanAppearance';
import { normalizedMail, presetProblem, selectedMail, type MailCard } from './kanbanMail/presets';

export const sourceNames = { buy: 'Buy', make: 'Make', move: 'Move' } as const;
export const headings: KanbanHeadings = {
  trigger: 'When this many remain',
  refill: 'Replenish this many',
  source: 'From',
  purchase: 'Purchase',
};
export const targetNames = {
  refill: 'Refill',
  procedure: 'View SOP',
  procedure2: 'View second SOP',
  supplier: 'Supplier',
  supplier2: 'Second email',
} as const;
export const printNames = {
  due: 'Print due',
  queued: 'In queue',
  printed: 'Printed',
  placed: 'Placed',
} as const;
export const colors = {
  auto: 'Match supply action',
  blue: 'Blue',
  amber: 'Amber',
  green: 'Green',
  red: 'Red',
  violet: 'Violet',
  black: 'Black',
} as const;
export function labelStatus(row: CardView) {
  return row.print_status ?? (row.needs_label ? 'due' : 'placed');
}
export function supplierDraft(row: MailCard) {
  const { card, version, refill } = row;
  const mail = selectedMail(row);
  const balance = refillProgress(card, refill);
  const quantity = balance?.partial
    ? balance.remaining + ' ' + balance.unit
    : card.order_quantity && card.order_unit
      ? card.order_quantity +
        ' ' +
        card.order_unit +
        ' (' +
        card.refill +
        ' ' +
        card.stock_unit +
        ' in stock units)'
      : card.refill + ' ' + card.stock_unit;
  const item =
    card.part_number + (card.design?.item_code ? ' · your item ' + card.design.item_code : '');
  const request =
    refill && ['requested', 'reordered'].includes(refill.state) ? '/' + refill.request : '';
  return [
    'Subject: ' + (mail?.subject ?? 'Availability of ' + item),
    '',
    'Hello ' + card.source + ',',
    'Please confirm availability, price and delivery time for ' + quantity + ' of ' + item + '.',
    ...(mail?.message ? ['', mail.message, ''] : []),
    'This is an inquiry only. Please do not ship against this message.',
    'Reference ' + card.card_id + '/' + version + request,
    '',
    'Thank you',
  ].join('\n');
}
const scanTargets = {
  SOP: 'procedure',
  SOP2: 'procedure2',
  SUPPLIER: 'supplier',
  SUPPLIER2: 'supplier2',
} as const;
export function cardCode(id: string, version: string, target: KanbanTarget = 'refill') {
  const suffix = Object.entries(scanTargets).find(([, action]) => action === target)?.[0];
  return 'KB/' + id + '/' + version + (suffix ? '/' + suffix : '');
}
export function codeGrid(row: CardView, target: KanbanTarget) {
  if (target === 'procedure') return row.procedure_grid;
  if (target === 'procedure2') return row.second_procedure_grid;
  if (target === 'supplier') return row.supplier_grid;
  if (target === 'supplier2') return row.second_supplier_grid;
  return row.grid;
}
export const refillNames = {
  requested: 'Requested',
  reordered: 'Reordered',
  refilled: 'Refilled',
  cancelled: 'Cancelled',
} as const;
// Group boundaries use source values. A real tag may be called “Untagged” in either language.
export function catalogGroup(
  row: Pick<CardView, 'card' | 'refill'>,
  by: CardQuery['group_by'],
  t: UiText,
) {
  if (by === 'area' || by === 'source') return { key: row.card[by], title: row.card[by] };
  if (by === 'state') {
    const state = row.refill?.state;
    return { key: state ?? 'ready', title: state ? t(refillNames[state]) : t('Ready') };
  }
  if (by === 'tag') {
    const tag = row.card.design?.tags?.[0];
    return { key: tag, title: tag ?? t('Untagged') };
  }
  return { key: undefined, title: '' };
}
export const bulkHeaders = [
  'Card ID',
  'Part',
  'Description',
  'Stock unit',
  'Trigger',
  'Refill',
  'Area',
  'Bin',
  'Second bin',
  'Buy/Make/Move',
  'Source',
  'Order quantity',
  'Order unit',
  'Lead days',
  'SOP ID',
  'Tags',
  'Template',
  'Color',
  'Supplier item',
  'Barcode',
  'Code 128',
  'Print barcode on bin labels',
  'Second SOP',
  'Custom field 1',
  'Custom field 2',
  'Print language',
  'Header color',
  'Header text color',
];
export const openPull = (row: CardView) =>
  row.refill?.state === 'requested' || row.refill?.state === 'reordered';

export function supplyChange(refill: RefillEvent, reference: string, expected: string) {
  const changedReference =
    reference.trim() && reference.trim() !== refill.reference ? reference.trim() : null;
  const changedDate = expected && expected !== refill.expected_date ? expected : null;
  if (!changedReference && !changedDate) return null;
  return { reference: changedReference, expected_date: changedDate };
}

// Card and SOP keys use the ASCII alphabet. Unicode uppercasing can turn a different
// input into a real key (for example, ß becomes SS). Leave it invalid for the user to fix.
export function uppercaseCardKey(value: string) {
  return value.replace(/[a-z]/g, (letter) => letter.toUpperCase());
}

export function parseCardScan(value: string) {
  const input = uppercaseCardKey(value.trim());
  if (leanId.test(input)) return { cardId: input };
  const [type, cardId, cardVersion, target, ...extra] = input.split('/');
  if (type !== 'KB' || !cardId || !leanId.test(cardId) || !counter(cardVersion) || extra.length)
    return null;
  if (Object.hasOwn(scanTargets, target))
    return { cardId, cardVersion, target: scanTargets[target as keyof typeof scanTargets] };
  return target === undefined ? { cardId, cardVersion } : null;
}

export function starterCard(partNumber = ''): KanbanCard {
  return {
    card_id: '',
    part_number: partNumber,
    area: '',
    bin: '',
    source_kind: 'move',
    source: '',
    stock_unit: 'EA',
    trigger: '',
    refill: '',
  };
}

// Keep the existing accessible photo contract on older service versions.
export function withCardPhotoLabel(card: KanbanCard): KanbanCard {
  if (!card.photo || card.photo.alt.trim()) return card;
  const label = card.description?.trim() || ('Part ' + card.part_number.trim()).trim();
  return { ...card, photo: { ...card.photo, alt: Array.from(label).slice(0, 96).join('').trim() } };
}

export function cardProblem(card: KanbanCard): UiKey | null {
  if (
    !leanId.test(card.card_id) ||
    (card.procedure_id && !leanId.test(card.procedure_id)) ||
    (card.second_procedure_id && !leanId.test(card.second_procedure_id))
  )
    return leanIdHint;
  if (
    card.second_procedure_id &&
    (!card.procedure_id || card.procedure_id === card.second_procedure_id)
  )
    return 'Choose two different approved SOP IDs.';
  if (!leanLabel(card.part_number, 48)) return 'Enter a part number of up to 48 characters.';
  if (![card.area, card.bin, card.source].every((field) => leanLabel(field)))
    return 'Specify the destination area, bin and source.';
  if (!Object.hasOwn(sourceNames, card.source_kind)) return 'Enter Buy, Make or Move.';
  if (
    card.second_bin &&
    (!leanLabel(card.second_bin) || leanCode(card.bin) === leanCode(card.second_bin))
  )
    return 'Choose two different bin locations.';
  if (
    (card.description && !leanLabel(card.description)) ||
    (card.used_for && !leanLabel(card.used_for))
  )
    return 'Use a description up to 96 characters.';
  if (!leanLabel(card.stock_unit, 12)) return 'Specify the stock unit.';
  if (!amount.test(card.trigger) || !amount.test(card.refill) || Number(card.refill) <= 0)
    return 'Use a trigger of zero or more and a positive refill. Use up to three decimal places.';
  if (
    (card.order_unit || card.order_quantity) &&
    (card.source_kind !== 'buy' ||
      !leanLabel(card.order_unit, 12) ||
      !card.order_quantity ||
      !amount.test(card.order_quantity) ||
      Number(card.order_quantity) <= 0)
  )
    return 'Enter both the positive purchase quantity and the purchase unit on a Buy card.';
  if (
    card.lead_days != null &&
    (!Number.isInteger(card.lead_days) || card.lead_days < 0 || card.lead_days > 3650)
  )
    return 'Lead days must be a whole number from 0 to 3,650.';
  if (card.photo?.alt.trim() && !leanLabel(card.photo.alt)) return 'Describe the part photo.';
  const design = card.design;
  const issue = appearanceProblem(design);
  if (issue) return issue;
  if (
    design?.headings &&
    (Object.values(design.headings).some((value) => value != null && !leanLabel(value, 24)) ||
      leanCode(design.headings.trigger) === leanCode(design.headings.refill))
  )
    return 'Use short labels and different words for the trigger and refill.';
  if (design?.template && !['standard', 'write_on'].includes(design.template))
    return 'Choose Standard or Write-on.';
  if (design?.color && !Object.hasOwn(colors, design.color))
    return 'Choose a card color from the list.';
  if (design?.item_code && !leanLabel(design.item_code, 36))
    return 'Use up to 36 characters for the supplier item.';
  if (design?.barcode && !/^[A-Z0-9][A-Z0-9 .$/+%-]{0,17}$/.test(design.barcode))
    return 'Use up to 18 characters for Code 39. Start with a letter or number.';
  if (
    design?.code128 != null &&
    (design.barcode ||
      !design.code128.trim() ||
      design.code128.length > 20 ||
      /[^ -~]/.test(design.code128))
  )
    return 'Use 1 to 20 printable ASCII characters for Code 128.';
  if (design?.barcode_on_bins && !design.barcode && !design.code128)
    return 'Print barcode on bin labels';
  if (design?.qr_target === 'procedure' && !card.procedure_id)
    return 'Add an approved SOP ID or choose a refill code.';
  if (design?.qr_target === 'procedure2' && !card.second_procedure_id)
    return 'Add a second approved SOP ID or choose a different code.';
  if (design?.qr_target === 'supplier' && !card.supplier?.links?.length && !card.supplier?.email)
    return 'Add a supplier link or email address, or choose a refill code.';
  if (design?.qr_target === 'supplier2' && !card.supplier?.second_email?.email)
    return 'Add a second email before choosing its code.';
  if (card.supplier && card.source_kind !== 'buy') return 'Use supplier terms only on a Buy card.';
  return tagProblem(design?.tags ?? []) || supplierProblem(card.supplier);
}

export function tagProblem(tags: string[]): UiKey | null {
  return tags.length > 8 ||
    tags.some((tag) => !leanLabel(tag, 28) || tag.includes(',')) ||
    new Set(tags.map(leanCode)).size !== tags.length
    ? 'Use up to 8 different tags of 28 characters each.'
    : null;
}
export function splitNames(text: string) {
  return text
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}
export function supplierProblem(supplier?: KanbanSupplier | null): UiKey | null {
  if (!supplier) return null;
  for (const link of supplier.links ?? []) {
    try {
      const url = new URL(link);
      if (
        !/^https:\/\/[a-z\d.-]+(?::\d+)?(?:[/?#]|$)/i.test(link) ||
        /[^!-~]|\\/.test(link) ||
        !url.hostname ||
        url.username ||
        url.password ||
        link.length > 512 ||
        url.port === '0'
      )
        throw Error();
    } catch {
      return 'Enter a full https:// link without a sign-in name or password.';
    }
  }
  const { email, price, carriage, currency, links = [], second_email } = supplier;
  if (links.length > 2 || new Set(links.map(leanCode)).size !== links.length)
    return 'Use up to two different supplier links.';
  if (second_email && (!email || !second_email.email))
    return 'Add the supplier email before copies.';
  const issue = presetProblem(supplier) || (second_email && presetProblem(second_email));
  if (issue) return issue;
  if (
    (price || carriage) &&
    (!/^[A-Z]{3}$/.test(currency ?? '') ||
      (price && !amount.test(price)) ||
      (carriage && !amount.test(carriage)))
  )
    return 'Enter a three-letter currency and costs with up to three decimal places.';
  if (!price && !carriage && currency) return 'Add a price or freight cost before currency.';
  if (!email && !links.length && !price && !carriage) return 'Add a supplier email, link or price.';
  return null;
}

export function normalizedSupplier(value?: KanbanSupplier | null) {
  if (!value) return null;
  const { price, carriage, currency } = value;
  const links = (value.links ?? []).map((v) => v.trim()).filter(Boolean);
  const emailFields = normalizedMail(value);
  if (!emailFields && !links.length && !price && !carriage && !currency) return null;
  return {
    ...(emailFields ?? { email: null, cc: [], bcc: [] }),
    links,
    price: price || null,
    carriage: carriage || null,
    currency: currency ?? (price || carriage ? 'USD' : null),
  };
}

export function changeCardMethod(
  card: KanbanCard,
  source_kind: KanbanCard['source_kind'],
): Partial<KanbanCard> {
  if (source_kind === card.source_kind) return {};
  const target = card.design?.qr_target;
  return {
    source_kind,
    source: '',
    supplier: null,
    design: {
      ...card.design,
      qr_target: target === 'supplier' || target === 'supplier2' ? 'refill' : target,
      item_code: null,
    },
    order_unit: null,
    order_quantity: null,
  };
}

export function duplicateCard(card: KanbanCard): KanbanCard {
  return { ...card, card_id: '', bin: '', second_bin: null, retired: false };
}

export function patchCard(card: KanbanCard, patch: KanbanPatch): KanbanCard {
  const {
    tags,
    color,
    headings,
    template,
    qr_target,
    clear_supplier,
    clear_description,
    clear_second_bin,
    ...fields
  } = patch;
  const changed = Object.fromEntries(
    Object.entries({ tags, color, headings, template, qr_target }).filter(
      ([, value]) => value != null,
    ),
  );
  const result = { ...card, ...fields };
  if (clear_description) result.description = null;
  if (clear_second_bin) result.second_bin = null;
  const switched = card.source_kind !== result.source_kind;
  const leftBuy = switched && card.source_kind === 'buy';
  if (leftBuy) {
    result.order_quantity = null;
    result.order_unit = null;
  }
  const different =
    leftBuy || (result.source_kind === 'buy' && (switched || card.source !== result.source));
  if (different || clear_supplier) {
    const design = { ...card.design };
    if (different) design.item_code = null;
    if (!patch.supplier) {
      result.supplier = null;
      if (design.qr_target === 'supplier' || design.qr_target === 'supplier2')
        design.qr_target = 'refill';
    }
    result.design = design;
  }
  if (Object.keys(changed).length) result.design = { ...result.design, ...changed };
  return result;
}

export function bulkCards(value: string, t: UiText = (key) => key) {
  const rows: CardChange[] = [];
  const issues: string[] = [];
  const seen = new Set<string>();
  const lines = value.replace(/\r\n?/g, '\n').split('\n');
  if (lines.filter((line) => line.trim()).length > 101)
    return { rows, issues: [t('Import up to 100 new cards at a time.')] };
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    // Both upper/lowercase and spaces are meaningful Code 128 data.
    const cells = line
      .split('\t')
      .map((field, column) => (bulkHeaders[column] === 'Code 128' ? field : field.trim()));
    if (
      index === 0 &&
      cells.length >= 11 &&
      cells.join('\t').toLowerCase() === bulkHeaders.slice(0, cells.length).join('\t').toLowerCase()
    )
      return;
    if (cells.length < 11 || cells.length > bulkHeaders.length) {
      issues.push(
        formatUi(t('Row {row} needs the first 11 columns, including any empty cells.'), {
          row: index + 1,
        }),
      );
      return;
    }
    const [
      id,
      part,
      description,
      unit,
      trigger,
      refill,
      area,
      bin,
      second,
      method,
      source,
      order,
      orderUnit,
      days,
      sop,
      tags,
      template,
      color,
      itemCode,
      barcode,
      code128,
      bins,
      secondSop,
      custom1,
      custom2,
      language,
      headerColor,
      ink,
    ] = cells;
    if (bins && !/^(yes|no|true|false|1|0)$/i.test(bins)) {
      issues.push(
        t('Row') + ' ' + (index + 1) + ' · ' + t('Print barcode on bin labels') + ' · Yes / No',
      );
      return;
    }
    const card: KanbanCard = {
      card_id: uppercaseCardKey(id),
      part_number: leanCode(part),
      description: description || null,
      stock_unit: unit,
      trigger,
      refill,
      area,
      bin,
      second_bin: second || null,
      source,
      source_kind: method.toLowerCase() as KanbanCard['source_kind'],
      order_quantity: order || null,
      order_unit: orderUnit || null,
      lead_days: days ? (/^\d+$/.test(days) ? Number(days) : NaN) : null,
      procedure_id: sop ? uppercaseCardKey(sop) : null,
      second_procedure_id: secondSop ? uppercaseCardKey(secondSop) : undefined,
      ...(cells.length > 15
        ? {
            design: {
              tags: splitNames(tags ?? ''),
              template: (template?.toLowerCase().replace('-', '_') || 'standard') as
                | 'standard'
                | 'write_on',
              color: (color?.toLowerCase() || 'auto') as keyof typeof colors,
              item_code: itemCode || null,
              barcode: barcode ? uppercaseCardKey(barcode) : null,
              code128: code128 || undefined,
              barcode_on_bins: /^(yes|true|1)$/i.test(bins ?? '') || undefined,
              custom_field_1: custom1 || undefined,
              custom_field_2: custom2 || undefined,
              print_language: (language?.toLowerCase() || undefined) as NonNullable<
                KanbanCard['design']
              >['print_language'],
              header_color: headerColor || undefined,
              header_text_color: (ink?.toLowerCase() || undefined) as 'black' | 'white' | undefined,
            },
          }
        : {}),
    };
    const problem = cardProblem(card);
    const issue = seen.has(card.card_id)
      ? t('Duplicate card ID') + ' ' + card.card_id
      : problem && t(problem);
    if (issue) issues.push(t('Row') + ' ' + (index + 1) + ' · ' + issue);
    else rows.push({ card, expected_version: '0' });
    seen.add(card.card_id);
  });
  if (rows.length > 100) issues.push(t('Import up to 100 new cards at a time.'));
  if (!issues.length && !rows.length) issues.push(t('Paste at least one row.'));
  return { rows, issues };
}

export function verifySelection(selection: LeanVersion[], items: CardView[]) {
  if (
    !selection.length ||
    selection.length !== items.length ||
    new Set(selection.map((item) => item.key)).size !== selection.length
  )
    throw new UiFailure('Your selection changed. Refresh the cards and select them again.');
  return selection.map(({ key, version }) => {
    const row = items.find((item) => item.card.card_id === key);
    if (!row || row.card.retired || row.version !== version)
      throw new UiFailure('Card {id} changed. Refresh and preview its current version.', {
        id: key,
      });
    return row;
  });
}
