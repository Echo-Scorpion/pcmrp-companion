import { expect, it } from 'vitest';
import {
  appendVaultDetail,
  itemPage,
  key,
  matchesLink,
  matchesProperty,
  parseVaultDetail,
  type VaultDetail,
  type VaultLink,
  type VaultLocation,
  type VaultProperty,
  type VaultSubject,
} from './vaultDetail';
import { searchable } from './vaultSession';
import { compareVaultDrawing } from './vaultDrawing';
import type { DrawingRelease } from './generated/types.gen';

const session = 'f'.repeat(32);
const ready = { status: 'ready', session };
const item = { kind: 'item', id: '21', master: '20', name: 'Mount', version: 3 } as const;
const child = { ...item, id: '11', master: '10', name: 'Pin' };
const assembly: VaultLocation = { ...item, section: 'uses' };
const base: VaultDetail = {
  subject: item,
  section: 'uses',
  coverage: 'complete',
  properties: [],
  links: [],
};
const field: VaultProperty = {
  id: '23',
  name: 'Finish',
  type: 'text',
  status: 'value',
  value: 'Blue',
  system: false,
};

it('round trips only canonical Vault iteration keys across signed and JavaScript boundaries', () => {
  const cap = (1n << 63n) - 1n;
  for (const pivot of [0n, 1n << 31n, 1n << 53n, cap, 1n << 64n]) {
    for (let offset = -2n; offset <= 2n; offset++) {
      const id = (pivot + offset).toString();
      for (const value of [id, '+' + id, '0' + id, id + '.0', id + ' ', Number(id)]) {
        const valid =
          typeof value === 'string' && value === id && pivot + offset > 0n && pivot + offset <= cap;
        expect(key(value)).toBe(valid);
        const list = { ...ready, items: [{ ...item, id: value }] };
        expect(itemPage(list, session)).toBe(valid);
        const detail = {
          ...base,
          links: [{ subject: { ...child, master: value }, relation: 'Child' }],
        };
        const parsed = parseVaultDetail({ ...ready, detail }, session, assembly);
        expect(parsed?.links[0].subject?.master).toBe(valid ? value : undefined);
      }
    }
  }
});

it('keeps every accepted search inside the native term and UTF-16 limits', () => {
  // The bridge counts terms before the reader removes duplicates. Its edge
  // padding consists of spaces and stars only, including around an empty term.
  for (let count = 0; count <= 9; count++) {
    const words = Array.from({ length: count }, (_, index) => 'P' + index);
    for (const edge of ['', ' * ', '**', '\u00a0*', '\u2003']) {
      const query = [...words, edge].join('&');
      if (searchable(query)) {
        const nativeCount = count + (edge === '\u00a0*' || edge === '\u2003' ? 1 : 0);
        expect(nativeCount, JSON.stringify(query)).toBeLessThanOrEqual(8);
        expect(count).toBeGreaterThan(0);
      }
      if (edge === '') expect(searchable(query)).toBe(count >= 1 && count <= 8);
    }
  }
  for (const char of ['A', '木', '🔩']) {
    for (const units of [119, 120, 121]) {
      const text = char.repeat(Math.floor(units / char.length)) + 'B'.repeat(units % char.length);
      expect(searchable(text)).toBe(units <= 120);
    }
  }
  for (const code of [0, 9, 10, 13, 31, 127, 159, 0xd800, 0xdfff]) {
    expect(searchable('pin' + String.fromCharCode(code) + 'base')).toBe(false);
  }
});

it('accepts display-only Vault components exclusively in version two Item Uses', () => {
  const unassigned = {
    componentName: 'Shim',
    relation: 'Unassigned component',
    quantity: '0',
    included: false,
  };
  const changes = [
    {},
    { included: true },
    { included: undefined },
    { quantity: '' },
    { componentName: '' },
    { subject: child },
    { relation: 'Parent item' },
    { id: '34' },
  ];
  for (const kind of ['file', 'item'] as const) {
    for (const section of [
      'properties',
      'uses',
      'parents',
      'items',
      'files',
      'versions',
    ] as const) {
      for (const componentRows of [true, false]) {
        for (const [index, change] of changes.entries()) {
          const target = { ...assembly, kind, section };
          const detail = {
            ...base,
            subject: { ...item, kind },
            section,
            links: [{ ...unassigned, ...change }],
          };
          const parsed = parseVaultDetail({ ...ready, detail }, session, target, componentRows);
          if (componentRows && kind === 'item' && section === 'uses' && index === 0) {
            expect(parsed?.links).toEqual([unassigned]);
            expect(parsed?.links[0]).not.toHaveProperty('subject');
          } else expect(parsed).toBeUndefined();
        }
      }
    }
  }
});

it('finds each displayed Vault placement label without changing inclusion or inventing an Item', () => {
  for (const quantity of ['0', '0.125', '12']) {
    for (const position of ['0', '002', '10']) {
      for (const included of [true, false]) {
        const placement = { quantity, position, unit: 'ea', reference: 'Right' };
        const links: VaultLink[] = [
          { ...placement, subject: child, relation: 'BOM component', included },
        ];
        if (!included)
          links.push({
            ...placement,
            relation: 'Unassigned component',
            componentName: 'Shim',
            included: false,
          });
        for (const row of links) {
          for (const label of [
            'qty ' + quantity + ' ea',
            'position ' + position,
            'reference right',
            included ? 'included' : 'excluded',
            row.subject ? 'version 3' : 'no vault item assigned',
          ]) {
            expect(matchesLink(row, label), label).toBeTruthy();
          }
          expect(matchesLink(row, included ? 'excluded' : 'included')).toBeFalsy();
          expect(!!matchesLink(row, 'version 3')).toBe(!!row.subject);
        }
      }
    }
  }
  const unsupported: VaultProperty = {
    id: '25',
    name: 'Image',
    type: 'image',
    system: true,
    status: 'unsupported',
  };
  expect(matchesProperty(unsupported, 'unsupported format')).toBe(true);
});

it('preserves ordered repeated placements across every partition of a four-row Vault BOM', () => {
  const rows: VaultLink[] = ['0', '2', '2', '7'].map((quantity, index) => ({
    relation: 'BOM component',
    subject: child,
    quantity,
    included: index > 0,
    position: index === 2 ? '1' : String(index),
  }));
  for (let mask = 0; mask < 8; mask++) {
    const ends = [1, 2, 3].filter((n) => mask & (1 << (n - 1))).concat(rows.length);
    for (let partial = -1; partial < ends.length; partial++) {
      let accumulated: VaultDetail | undefined;
      let start = 0;
      for (const [index, end] of ends.entries()) {
        const detail = {
          ...base,
          links: rows.slice(start, end),
          coverage: index === partial ? 'partial' : 'complete',
          more: end < rows.length ? String(end).repeat(32) : undefined,
        };
        const page = parseVaultDetail({ ...ready, detail }, session, assembly);
        expect(page).toBeDefined();
        accumulated = accumulated ? appendVaultDetail(accumulated, page!) : page!;
        expect(accumulated.links).toEqual(rows.slice(0, end));
        expect(accumulated.more).toEqual(detail.more);
        expect(accumulated.coverage).toBe(
          partial >= 0 && partial <= index ? 'partial' : 'complete',
        );
        for (const coverage of ['unavailable', 'withheld'] as const) {
          const denied = appendVaultDetail(accumulated, { ...base, coverage });
          expect(denied).toEqual({ ...base, coverage });
        }
        start = end;
      }
    }
  }
});

it('keeps Vault detail replies within both the row and UTF-8 wire budgets', () => {
  const target: VaultLocation = { ...assembly, section: 'properties' };
  for (const count of [0, 1, 99, 100, 101]) {
    const detail = { ...base, section: 'properties', properties: Array(count).fill(field) };
    expect(!!parseVaultDetail({ ...ready, detail }, session, target)).toBe(count <= 100);
  }
  for (const delta of [-1, 0, 1]) {
    const properties = Array.from({ length: 100 }, (_, i) => ({
      ...field,
      id: String(i + 1),
      value: '木'.repeat(6900) + '🔩',
    }));
    const detail = { ...base, section: 'properties', properties };
    const reply = { ...ready, detail };
    const spare = 2_097_152 - new Blob([JSON.stringify(reply)]).size + delta;
    properties.forEach((row, i) => {
      row.value += 'x'.repeat(Math.floor(spare / 100) + Number(i < spare % 100));
    });
    expect(new Blob([JSON.stringify(reply)]).size).toBe(2_097_152 + delta);
    expect(!!parseVaultDetail(reply, session, target)).toBe(delta <= 0);
  }
});

it('requires unambiguous approved drawing evidence regardless of Vault property order', () => {
  const release: DrawingRelease = {
    part_number: 'BR-02',
    drawing_number: 'D-7',
    drawing_revision: 'B',
    print_basis: 'part_match',
    approved_at: '2026-12-01T12:00:00Z',
    published_at: null,
    basis: {
      description: 'Bracket',
      source_revision: 'R1',
      bom_revision: null,
      effective_date: null,
      serial_scope: '',
    },
    original: {
      resource_id: '22222222-2222-4222-8222-222222222222',
      generation_id: 'a'.repeat(64),
      item_id: 'test',
      sha256: 'c'.repeat(64),
      byte_length: 2,
      filename: 'Bracket.pdf',
      page_count: 1,
    },
  };
  const part: VaultProperty = { ...field, name: 'Part Number', value: release.part_number };
  const drawing: VaultProperty = {
    ...field,
    id: '42',
    name: 'Drawing Number',
    value: release.drawing_number,
  };
  const file: VaultSubject = { ...item, kind: 'file' };
  const evidence: VaultProperty[][] = [
    [part, drawing],
    [part],
    [drawing],
    [part, drawing, { ...part, id: '33', name: ' PART NUMBER ' }],
    [part, { ...drawing, id: part.id }],
    [part, { ...drawing, status: 'truncated' }],
    [part, { ...drawing, type: 'other' }],
    [{ ...part, value: 'BR-02 ' }, drawing],
  ];
  for (const [index, rows] of evidence.entries()) {
    for (const properties of [rows, [...rows].reverse()]) {
      for (const revision of ['B', 'b', 'C', '', undefined]) {
        const detail: VaultDetail = {
          ...base,
          subject: { ...file, revision },
          section: 'properties',
          properties,
        };
        const verdict = revision === 'B' ? 'matches' : revision ? 'different' : 'unknown';
        expect(compareVaultDrawing(detail, release)).toBe(index === 0 ? verdict : 'unlinked');
        for (const change of [
          { more: session },
          { coverage: 'partial' as const },
          { subject: item },
        ]) {
          expect(compareVaultDrawing({ ...detail, ...change }, release)).toBe('incomplete');
        }
      }
    }
  }
});
