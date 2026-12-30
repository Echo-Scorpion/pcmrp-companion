import type { InventoryRow, TypePatch } from './generated/types.gen';
import { destinationForSizing, shortageDestinationLabels, visibleOnBoard } from './shortageRouting';

export type PreviewRule = TypePatch & { name: string };
export type RuleSample = {
  number: string;
  structure: 'assembly' | 'part' | 'part-bom';
  lead?: number;
  leadSource?: InventoryRow['lead_source'];
  supplyReview?: boolean;
};
export type PreviewPermissions = {
  viewPurchasing: boolean;
  preparePurchases: boolean;
  editBom: boolean;
  manageTypes: boolean;
};

// apply_type_change normalizes new names and renames. Keep the stored spelling
// for other edits, including an existing mixed-case custom type.
function previewTypeName({ name, new_name }: PreviewRule) {
  const proposed = new_name ?? name;
  const key = proposed.trim().toUpperCase();
  if (key === 'SUB_ASSEMBLY' || key === 'SUB ASSEMBLY') return 'SUB ASSEMBLY';
  return proposed === name ? name : key;
}

// Explicit assignments use pcmrp.sourcing rules. Both implementations run
// contracts/part-type-preview-examples.json, including every aerial prefix.
export const aerialPrefixes = [
  'UTLN',
  'UTLI',
  'UVN',
  'UVI',
  'UJI',
  'UJN',
  'UTN',
  'UTI',
  'ARP',
  'ASC',
  'ASP',
] as const;
function sampleSource(
  typeName: string,
  sourcing: PreviewRule['sourcing'],
  sample: RuleSample,
): 'make' | 'buy' | 'review' {
  if (sourcing === 'make' || sourcing === 'buy') return sourcing;
  const name = typeName.trim().toUpperCase();
  if (name === 'PURCHASED') return 'buy';
  if (['ASSEMBLY', 'SUB ASSEMBLY', 'WELD', 'FAB'].includes(name)) return 'make';
  if (sample.structure === 'assembly') return 'make';
  if (sample.structure === 'part') return 'buy';
  return aerialPrefixes.some((prefix) => sample.number.startsWith(prefix)) ? 'make' : 'review';
}

function handoff(
  destination: keyof typeof shortageDestinationLabels | null,
  mrp: boolean,
  access: PreviewPermissions,
  structure: RuleSample['structure'],
) {
  if (!destination) return { action: 'No row or action', blocked: false };
  // The manual Work Orders picker accepts AssemblyRow (A) only. Book review
  // also admits a made part with a BOM, which can reach this same destination.
  if (destination === 'work-orders' && structure !== 'assembly')
    return {
      action:
        'Open Work Orders to review. Its manual catalog lists assemblies only, so this part cannot be selected there.',
      blocked: true,
    };
  if (destination === 'quotes') {
    if (!access.viewPurchasing)
      return { action: 'Purchasing access is required to open Supplier Quotes.', blocked: true };
    return {
      action: access.preparePurchases ? 'Prepare a supplier quote' : 'View supplier quotes only',
      blocked: false,
    };
  }
  if (destination === 'mrp') {
    if (!mrp) return { action: 'The type is hidden on Purchasing MRP.', blocked: true };
    return {
      action: access.preparePurchases
        ? 'Open Purchasing MRP and prepare a quote'
        : access.viewPurchasing
          ? 'View Purchasing MRP and prices'
          : 'View Purchasing MRP without supplier prices',
      blocked: false,
    };
  }
  if (destination === 'shortages')
    return { action: 'This action returns to the same Shortages board.', blocked: true };
  if (destination === 'bom-editor' && !access.editBom)
    return { action: 'View the BOM without editing drafts', blocked: false };
  if (destination === 'settings' && !access.manageTypes)
    return { action: 'View part types without editing', blocked: false };
  return { action: 'Open ' + shortageDestinationLabels[destination], blocked: false };
}

/** One proposed type assignment and one net shortage, independent of any saved policy or packet. */
export function previewPartType(rule: PreviewRule, sample: RuleSample, access: PreviewPermissions) {
  const typeName = previewTypeName(rule);
  const source = sampleSource(typeName, rule.sourcing, sample);
  const board = {
    show_in_mrp: rule.show_in_mrp ?? true,
    show_in_shortages: rule.show_in_shortages ?? true,
    shortage_destination: rule.shortage_destination ?? 'auto',
  };
  const mrp = visibleOnBoard(board, 'mrp');
  const shortages = visibleOnBoard(board, 'shortages');
  const status = sample.supplyReview
    ? 'review_supply'
    : source === 'make'
      ? 'make_in_house'
      : source === 'buy'
        ? 'unknown_pack'
        : 'review_sourcing';
  const destination = shortages ? destinationForSizing(board, status) : null;
  const retainedLead =
    !!sample.lead &&
    sample.lead > 0 &&
    (sample.leadSource === 'override' || sample.leadSource === 'pcmrp');
  const configured = rule.default_lead_time_days ?? 0;
  const lead = retainedLead ? sample.lead : configured > 0 ? configured : 5;
  const assembly =
    sample.structure === 'assembly' || (sample.structure === 'part-bom' && source === 'make');
  return {
    typeName,
    source,
    lead,
    retainedLead,
    book: !!rule.is_work_order && assembly,
    report: !!rule.show_in_production_orders,
    shipout: !!rule.show_in_shipout,
    mrp,
    shortages,
    destination,
    ...handoff(destination, mrp, access, sample.structure),
  };
}
