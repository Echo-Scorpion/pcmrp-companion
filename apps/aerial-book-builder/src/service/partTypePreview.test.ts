import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  aerialPrefixes,
  previewPartType,
  type PreviewRule,
  type RuleSample,
} from './partTypeRules';

const rule: PreviewRule = {
  name: 'New machining',
  is_work_order: true,
  sourcing: 'make',
  show_in_production_orders: true,
  default_lead_time_days: 7,
};
const sample: RuleSample = { number: 'TEST-001', structure: 'part-bom' };
const reader = {
  viewPurchasing: false,
  preparePurchases: false,
  editBom: false,
  manageTypes: false,
};

type Assignment = {
  number: string;
  structure: RuleSample['structure'];
  current?: string;
  name: string;
  sourcing: PreviewRule['sourcing'];
  display: string;
  method: 'make' | 'buy' | 'review';
};
const {
  examples,
  aerial,
}: {
  examples: Assignment[];
  aerial: Omit<Assignment, 'number'> & { prefixes: string[] };
} = JSON.parse(
  readFileSync(
    new URL('../../../../contracts/part-type-preview-examples.json', import.meta.url),
    'utf8',
  ),
);

describe('try one proposed Part Type', () => {
  it('covers exactly the prefixes in the shared service examples', () => {
    expect([...aerialPrefixes].sort()).toEqual([...aerial.prefixes].sort());
  });

  it.each([
    ...examples,
    ...aerial.prefixes.map((prefix) => ({ ...aerial, number: prefix + '-TEST' })),
  ])('matches the service type and supply method for $number', (example) => {
    const preview = previewPartType(
      { name: example.current ?? '', new_name: example.name, sourcing: example.sourcing },
      { number: example.number, structure: example.structure },
      reader,
    );
    expect(preview).toMatchObject({ typeName: example.display, source: example.method });
  });

  it('checks Book eligibility against both a type and an assembly or made BOM', () => {
    expect(previewPartType(rule, sample, reader)).toMatchObject({
      book: true,
      report: true,
      shipout: false,
      mrp: true,
      shortages: true,
      destination: 'work-orders',
      source: 'make',
      lead: 7,
      blocked: true,
    });
    expect(previewPartType(rule, { ...sample, structure: 'part' }, reader).book).toBe(false);
    expect(previewPartType({ ...rule, is_work_order: false }, sample, reader).book).toBe(false);
    expect(previewPartType({ ...rule, sourcing: 'buy' }, sample, reader).book).toBe(false);
    expect(
      previewPartType({ ...rule, sourcing: 'buy' }, { ...sample, structure: 'assembly' }, reader)
        .book,
    ).toBe(true);
  });
  it('distinguishes a made Book component from a selectable manual Work Order assembly', () => {
    const component = previewPartType(rule, sample, reader);
    expect(component.book).toBe(true);
    expect(component.action).toContain('assemblies only');
    expect(previewPartType(rule, { ...sample, structure: 'assembly' }, reader)).toMatchObject({
      destination: 'work-orders',
      blocked: false,
      action: 'Open Work Orders',
    });
  });
  it('recalculates automatic routing for the sample and preserves outstanding supply review', () => {
    const auto = { ...rule, sourcing: 'auto' as const };
    expect(previewPartType(auto, sample, reader)).toMatchObject({
      source: 'review',
      destination: 'inventory',
    });
    expect(previewPartType(auto, { ...sample, structure: 'part' }, reader)).toMatchObject({
      source: 'buy',
      destination: 'mrp',
    });
    expect(previewPartType(auto, { ...sample, structure: 'assembly' }, reader)).toMatchObject({
      source: 'make',
      destination: 'work-orders',
    });
    expect(
      previewPartType({ ...auto, name: 'WELD' }, { ...sample, structure: 'part' }, reader).source,
    ).toBe('make');
    expect(previewPartType({ ...auto, name: 'PURCHASED' }, sample, reader).source).toBe('buy');
    expect(previewPartType(auto, { ...sample, number: 'UTLN-TEST' }, reader).source).toBe('make');
    expect(previewPartType(rule, { ...sample, supplyReview: true }, reader).destination).toBe(
      'inventory',
    );
  });
  it('distinguishes a blocked handoff, a price reader, and a preparer without changing the draft', () => {
    const proposed = Object.freeze({ ...rule, shortage_destination: 'quotes' as const });
    expect(previewPartType(proposed, sample, reader)).toMatchObject({
      destination: 'quotes',
      blocked: true,
    });
    const read = previewPartType(proposed, sample, { ...reader, viewPurchasing: true });
    expect(read.action).toContain('View');
    expect(read.blocked).toBe(false);
    const buyer = previewPartType(proposed, sample, {
      ...reader,
      viewPurchasing: true,
      preparePurchases: true,
    });
    expect(buyer.action).toContain('Prepare');
    expect(
      previewPartType({ ...proposed, show_in_shortages: false }, sample, reader),
    ).toMatchObject({
      shortages: false,
      blocked: false,
      destination: null,
    });
    expect(
      previewPartType(
        { ...proposed, shortage_destination: 'mrp', show_in_mrp: false },
        sample,
        reader,
      ).blocked,
    ).toBe(true);
  });
  it('keeps report, MRP, shipout and lead precedence independent', () => {
    const hidden = {
      ...rule,
      show_in_production_orders: false,
      show_in_shipout: true,
      show_in_mrp: false,
    };
    expect(
      previewPartType(hidden, { ...sample, lead: 11, leadSource: 'override' }, reader),
    ).toMatchObject({
      report: false,
      shipout: true,
      mrp: false,
      book: true,
      lead: 11,
    });
    expect(previewPartType(rule, { ...sample, lead: 12, leadSource: 'pcmrp' }, reader).lead).toBe(
      12,
    );
    expect(previewPartType({ ...rule, default_lead_time_days: 0 }, sample, reader).lead).toBe(5);
  });
});
