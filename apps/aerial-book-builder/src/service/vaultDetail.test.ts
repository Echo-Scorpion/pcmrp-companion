import { describe, expect, it } from 'vitest';
import {
  matchesLink,
  matchesProperty,
  parseVaultDetail,
  type VaultLocation,
  type VaultProperty,
} from './vaultDetail';

const session = 'a'.repeat(32);
const target: VaultLocation = {
  kind: 'item',
  id: '9223372036854775807',
  master: '9007199254740993',
  version: 3,
  section: 'uses',
};
const subject = {
  kind: 'item',
  id: target.id,
  master: target.master,
  version: target.version,
  name: 'TEST-300',
  title: 'Test fixture',
  revision: 'B',
  state: 'In review',
  category: 'Assembly',
  author: 'Reviewer',
  modified: '2026-12-01T17:01:02.3456789Z',
} as const;
const property: VaultProperty = {
  id: '1',
  name: 'Requires finish',
  type: 'yes_no',
  system: false,
  status: 'value',
  value: 'False',
};
const component = {
  subject: { ...subject, name: 'TEST-010', id: '3', master: '2' },
  relation: 'BOM component',
  position: '10',
  quantity: '0',
  unit: 'ea',
  included: false,
  reference: 'Left',
  properties: [property],
};
const page = {
  subject,
  section: target.section,
  coverage: 'partial',
  properties: [],
  links: [component, { ...component, position: '20', included: true }],
  more: 'b'.repeat(32),
};
const ready = { status: 'ready', session };
const reply = { ...ready, detail: page };
const properties = { subject, section: 'properties', coverage: 'complete', links: [] };
const readProperties = (rows: unknown[]) =>
  parseVaultDetail({ ...ready, detail: { ...properties, properties: rows } }, session, {
    ...target,
    section: 'properties',
  });

describe('Vault detail replies', () => {
  it('binds the response to the Item view requested and refuses unexpected view changes', () => {
    const current = { ...target, view: 'current' } as const;
    const saved = { ...target, view: 'saved' } as const;
    const named = (view: string) => ({ ...ready, detail: { ...page, view } });
    expect(parseVaultDetail(named('current'), session, current, true)?.view).toBe('current');
    expect(parseVaultDetail(named('earlier'), session, current, true)?.view).toBe('earlier');
    expect(parseVaultDetail(named('saved'), session, saved, true)?.view).toBe('saved');
    expect(parseVaultDetail(named('earlier'), session, saved, true)).toBeUndefined();
    expect(parseVaultDetail(named('other'), session, current, true)).toBeUndefined();
    expect(parseVaultDetail(named('current'), session, saved, true)).toBeUndefined();
    expect(parseVaultDetail(named('saved'), session, current, true)).toBeUndefined();
    expect(parseVaultDetail(named('current'), session, target, true)).toBeUndefined();
    expect(parseVaultDetail(reply, session, current, true)).toBeUndefined();
    expect(parseVaultDetail(named('current'), session, current, false)).toBeUndefined();
  });

  const unassigned = {
    componentName: 'Cab Decal',
    relation: 'Unassigned component',
    included: false,
    position: '010',
    quantity: '0.125',
    unit: 'EA',
    reference: 'R2',
    properties: [property],
  };
  const components = (row: unknown) => ({
    ...ready,
    detail: { ...page, links: [component, row] },
  });

  it('keeps unassigned components searchable without a fictional Item or revision', () => {
    const result = parseVaultDetail(components(unassigned), session, target, true);
    expect(result?.links).toEqual([component, unassigned]);
    const line = result!.links[1];
    expect(line.subject).toBeUndefined();
    for (const field of [
      'decal',
      'unassigned',
      '010',
      '0.125 ea',
      'r2',
      'excluded',
      'requires finish',
    ])
      expect(matchesLink(line, field)).toBe(true);
    expect(matchesLink(line, 'version')).toBeFalsy();
    expect(matchesLink(line, 'revision')).toBeFalsy();
    expect(parseVaultDetail(components(unassigned), session, target)).toBeUndefined();
  });

  it.each([
    { included: true },
    { included: undefined },
    { subject: component.subject },
    { componentName: ' ' },
    { componentName: 42 },
    { relation: 'BOM component' },
    { id: '123' },
    { quantity: undefined },
    { properties: [{ ...property, status: 'unknown' }] },
  ])('rejects ambiguous component data %o', (change) => {
    expect(
      parseVaultDetail(components({ ...unassigned, ...change }), session, target, true),
    ).toBeUndefined();
  });

  it('only allows unassigned rows on the selected Item BOM', () => {
    const single = { ...page, links: [unassigned] };
    for (const section of ['parents', 'versions', 'files'] as const) {
      const attempt = { ...ready, detail: { ...single, section } };
      expect(parseVaultDetail(attempt, session, { ...target, section }, true)).toBeUndefined();
    }
    const detail = { ...single, subject: { ...subject, kind: 'file' } };
    expect(
      parseVaultDetail({ ...ready, detail }, session, { ...target, kind: 'file' }, true),
    ).toBeUndefined();
  });

  it('retains exact int64 keys, repeated placements, zero and excluded lines', () => {
    const result = parseVaultDetail(reply, session, target);
    expect(result).toEqual({ ...page, assignedOnly: true });
    expect(result?.links.map((row) => row.position)).toEqual(['10', '20']);
    expect(matchesLink(component, '0 ea')).toBe(true);
    expect(matchesLink(component, 'excluded')).toBe(true);
    expect(matchesLink(component, 'included')).toBeFalsy();
    expect(matchesLink(component, 'requires finish')).toBe(true);
    expect(matchesProperty(property, 'false')).toBe(true);
  });

  it('keeps readable text distinct from empty, truncated and unsupported fields', () => {
    const rows = [
      property,
      { ...property, type: 'number', value: '0' },
      { ...property, type: 'date', value: 'Dec 1, 2026' },
      { ...property, type: 'text', status: 'truncated', value: '<b>test</b>' },
      { id: '2', name: 'Thumbnail', type: 'image', system: true, status: 'unsupported' },
      { id: '3', name: 'Notes', type: 'other', system: false, status: 'empty' },
    ];
    expect(readProperties(rows)?.properties).toEqual(rows);
    expect(readProperties(Array(100).fill(property))?.properties).toHaveLength(100);
    expect(readProperties(Array(101).fill(property))).toBeUndefined();
    expect(readProperties([{ ...property, value: '片'.repeat(700000) }])).toBeUndefined();
  });

  it.each(['complete', 'partial', 'withheld', 'unavailable'])(
    'does not infer coverage from a zero-length %s reply',
    (coverage) => {
      const detail = { subject, section: 'uses', coverage, properties: [], links: [] };
      expect(parseVaultDetail({ ...ready, detail }, session, target)?.coverage).toBe(coverage);
    },
  );

  it.each([
    { status: 'restricted' },
    { session: '2'.repeat(32) },
    { detail: null },
    { files: [] },
    { message: 'raw connector message' },
  ])('rejects the wrong envelope %o', (change) => {
    expect(parseVaultDetail({ ...reply, ...change }, session, target)).toBeUndefined();
  });

  it.each([
    { kind: 'file' },
    { id: '10' },
    { master: '9' },
    { version: 4 },
    { section: 'parents' as const },
  ] as const)('requires the exact requested iteration and section %o', (change) => {
    expect(parseVaultDetail(reply, session, { ...target, ...change })).toBeUndefined();
  });

  it.each([
    { subject: null },
    { subject: { ...subject, name: '  ' } },
    { subject: { ...subject, title: { text: 'Unexpected' } } },
    { subject: { ...subject, modified: 'yesterday' } },
    { links: undefined },
    { links: Array(101).fill(component) },
    { properties: [property] },
    { coverage: 'withheld' },
    { coverage: 'unavailable' },
    { coverage: 'unknown' },
    { more: 'F'.repeat(32) },
    { more: 'c'.repeat(31) },
    { more: null },
  ])('rejects malformed or inconsistent detail pages (case %#)', (change) => {
    const detail = { ...page, ...change };
    expect(parseVaultDetail({ ...ready, detail }, session, target)).toBeUndefined();
  });

  it.each([
    { subject: { ...subject, kind: 'file' } },
    { subject: { ...subject, id: '01' } },
    { subject: { ...subject, id: '0' } },
    { subject: { ...subject, id: '9223372036854775808' } },
    { subject: { ...subject, master: 42 } },
    { subject: { ...subject, version: 0 } },
    { subject: { ...subject, version: 1.5 } },
    { relation: '' },
    { quantity: 0 },
    { position: 2 },
    { included: 'false' },
    { properties: [{ ...property, value: false }] },
    { url: 'unexpected' },
  ])('rejects malformed or unrelated links (case %#)', (change) => {
    const detail = { ...page, links: [{ ...component, ...change }] };
    expect(parseVaultDetail({ ...ready, detail }, session, target)).toBeUndefined();
  });

  it.each([
    { id: '-1' },
    { name: '' },
    { type: 'binary' },
    { value: 0 },
    { value: undefined },
    { status: 'truncated', value: undefined },
    { status: 'unsupported' },
    { status: 'empty' },
    { status: 'other' },
    { system: 'true' },
    { bytes: [1, 2] },
  ])('rejects malformed properties (case %#)', (change) => {
    expect(readProperties([{ ...property, ...change }])).toBeUndefined();
  });

  it('checks cross-kind links and keeps item history on the same master', () => {
    const files = { ...page, section: 'files' };
    const request = { ...target, section: 'files' as const };
    expect(parseVaultDetail({ ...ready, detail: files }, session, request)).toBeUndefined();
    const file = { subject: { ...subject, kind: 'file' }, relation: 'Primary' };
    const linked = { ...files, links: [file] };
    expect(parseVaultDetail({ ...ready, detail: linked }, session, request)?.links).toEqual([file]);
    const versions = { ...page, section: 'versions' };
    expect(
      parseVaultDetail({ ...ready, detail: versions }, session, { ...target, section: 'versions' }),
    ).toBeUndefined();
  });
});
