import { describe, expect, it } from 'vitest';
import { findGuides, indexGuides } from './guideSearch';
import type { Guide } from './guide';

const guides: Guide[] = [
  {
    id: 'issue',
    page: 'ecns',
    title: 'Review and approve an ECN',
    summary: 'Send a change to pc/MRP.',
    terms: 'release bill of materials',
    steps: [
      ['Open the queue', 'Check the proposed usage.'],
      ['Review the difference', 'Confirm the new quantity per parent.'],
    ],
    outcome: 'The approval is recorded.',
  },
  {
    id: 'rfq',
    page: 'quotes',
    title: 'Ask vendors for a quote',
    summary: 'Compare offers on one request.',
    terms: 'supplier RFQ price',
    steps: [['Select the part', 'Choose a supplier and save.']],
    outcome: 'Send each supplier their own request.',
  },
  {
    id: 'duplicate',
    page: 'bom-editor',
    title: 'Duplicate a BOM',
    summary: 'Copy an assembly while keeping the original.',
    terms: 'reusable engineering',
    steps: [
      ['Open the assembly', 'Find the original part in the catalog.'],
      ['Give it a number', 'Check the description for the new assembly.'],
    ],
    outcome: 'There are now two assemblies.',
  },
];

describe('Help search', () => {
  const index = indexGuides(guides);
  it.each([
    ['How can I copy a bill of materials?', 'duplicate'],
    ['duplictae BOM', 'duplicate'],
    ['supplir price', 'rfq'],
    ['Súpp & RFQ', 'rfq'],
    ['approv e.c.n.', 'issue'],
    ['send bom to pcmrp', 'issue'],
  ])('matches intent and ranks the relevant task for %s', (query, id) => {
    expect(findGuides(index, query)[0]?.id).toBe(id);
  });

  it('uses the actual instructions when searching for a step', () => {
    expect(findGuides(index, 'quantity per parent').map((guide) => guide.id)).toEqual(['issue']);
  });

  it('returns the library in reading order for a blank query and no guess for nonsense', () => {
    expect(findGuides(index, '')).toEqual(guides);
    expect(findGuides(index, 'xzxyzx xyzzy')).toEqual([]);
    expect(findGuides(index, 'ZZ')).toEqual([]);
  });
});
