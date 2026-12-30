import type { KanbanPhoneSave, ServiceContext } from '../service/generated/types.gen';
import type { Card } from '../service/kanbanClient';
import {
  cardProblem,
  withCardPhotoLabel,
  headings,
  normalizedSupplier,
  parseCardScan,
  splitNames,
  starterCard,
  uppercaseCardKey,
} from '../service/kanbanCards';
import { cardDifferences } from '../service/kanbanFields';
import { leanCode, leanLabel } from '../service/leanValues';
import { PhoneIssue, type PhoneView, type Query } from './requests';

export function cardQuery(text: string, intent: Query['intent']): Query {
  const scan = parseCardScan(text);
  if (!scan || (intent === 'new' && scan.cardVersion)) throw new PhoneIssue('number');
  return {
    card_id: scan.cardId,
    intent,
    ...(scan.cardVersion ? { label_version: scan.cardVersion } : {}),
  };
}

export function draftCard(view: PhoneView): Card {
  return (
    view.card ?? {
      ...starterCard(),
      card_id: view.card_id,
      design: { headings: view.headings, template: 'standard' },
    }
  );
}

export type SavePlan = Readonly<{
  id: string;
  body: string;
  context: ServiceContext;
  cardId: string;
  version: string;
  review: boolean;
}>;

export function normalizedCard(view: PhoneView, input: Card): Card {
  const buyer = input.source_kind === 'buy';
  const design = input.design;
  return {
    ...input,
    part_number: leanCode(input.part_number),
    source: input.source.trim(),
    area: input.area.trim(),
    bin: input.bin.trim(),
    description: input.description?.trim() || null,
    ...(input.used_for !== undefined && { used_for: input.used_for?.trim() || null }),
    second_bin: input.second_bin?.trim() || null,
    stock_unit: input.stock_unit.trim(),
    procedure_id: input.procedure_id ? uppercaseCardKey(input.procedure_id.trim()) : null,
    second_procedure_id: input.second_procedure_id
      ? uppercaseCardKey(input.second_procedure_id.trim())
      : undefined,
    order_quantity: buyer ? input.order_quantity || null : null,
    order_unit: buyer ? input.order_unit?.trim() || null : null,
    supplier: buyer ? normalizedSupplier(input.supplier) : null,
    design: {
      ...design,
      ...(!buyer && view.card?.source_kind === 'buy' && { item_code: null }),
      code128: design?.code128 || undefined,
      headings: design?.headings ?? (view.card ? headings : view.headings),
      tags: splitNames(design?.tags?.join(',') ?? ''),
      qr_target:
        !buyer && (design?.qr_target === 'supplier' || design?.qr_target === 'supplier2')
          ? 'refill'
          : (design?.qr_target ?? 'refill'),
    },
  };
}

export function prepareSave(view: PhoneView, input: Card, note: string): SavePlan {
  const card = withCardPhotoLabel(normalizedCard(view, input));
  if (
    card.card_id !== view.card_id ||
    card.retired ||
    (!view.purchasing && card.supplier) ||
    (!view.procedures &&
      (card.procedure_id !== (view.card?.procedure_id ?? null) ||
        card.second_procedure_id !== (view.card?.second_procedure_id ?? undefined) ||
        ((card.design?.qr_target === 'procedure' || card.design?.qr_target === 'procedure2') &&
          view.card?.design?.qr_target !== card.design.qr_target)))
  )
    throw new PhoneIssue('access');
  if (cardProblem(card) || !leanLabel(note)) throw new PhoneIssue('invalid');
  if (
    view.card &&
    !cardDifferences(view.card, card).fields.length &&
    view.card.photo?.data === card.photo?.data
  )
    throw new PhoneIssue('empty');
  const command: KanbanPhoneSave = {
    expected_context: view.context,
    expected_policy: view.policy_revision,
    expected_review: view.approval_required,
    note: note.trim(),
    rows: [{ expected_version: view.version, card }],
  };
  const body = JSON.stringify(command);
  if (new TextEncoder().encode(body).length > 256 * 1024) throw new PhoneIssue('large');
  return Object.freeze({
    id: crypto.randomUUID(),
    body,
    context: view.context,
    cardId: view.card_id,
    version: view.version,
    review: view.approval_required,
  });
}
