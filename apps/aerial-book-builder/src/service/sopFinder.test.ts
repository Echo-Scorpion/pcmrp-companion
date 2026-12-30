import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ProcedureSummary } from './generated/types.gen';
import { UiLanguageContext } from './interfaceLanguage';
import { draftKey } from './leanDrafts';
import { SopFinder, SopPictureList } from './SopFinder';
import { applyFolder, finderProblem, finderQuery, toggleKind } from './procedureFinder/criteria';

const item: ProcedureSummary = {
  procedure_id: 'REF-031',
  revision: '2',
  revision_note: 'Synthetic',
  status: 'reviewing',
  title: 'Check label',
  languages: ['en'],
  station: 'Assembly',
  folder: 'Shop / Bench',
  tags: ['Move'],
  approvals: 1,
  signoffs: 2,
  requires_reverification: false,
  operation: null,
  part_number: null,
  changed_at: '2026-12-24T22:33:00Z',
  creator: 'A. Example',
  writer: 'B. Example',
  owner_name: 'C. Example',
  header_colour: '#792d3b',
};

describe('Procedure finder', () => {
  it('converts the former single type to an intersection without broadening other filters', () => {
    const filters = toggleKind(
      { kind: 'checklist', tag: ' Clip ', created_by: ' A. Example ', owned_by: ' C. Example ' },
      'advanced',
    );
    expect(finderQuery(filters, true)).toMatchObject({
      finder: true,
      kinds: ['checklist', 'advanced'],
      tag: 'Clip',
      created_by: 'A. Example',
      owned_by: 'C. Example',
    });
    expect(finderQuery(filters, true).kind).toBeUndefined();
    expect(finderQuery(filters, false).created_by).toBeUndefined();
    expect(finderQuery(filters, false).owned_by).toBeUndefined();
    expect(toggleKind(filters, 'advanced').kinds).toEqual(['checklist']);
    expect(finderQuery({ folder_scope: 'unfiled', folder: 'Shop' }, true).folder).toBeNull();
  });
  it('keeps incomplete dates, paths and colors off the wire', () => {
    expect(finderProblem({ date_from: '2031-02-01', date_to: '2031-01-31' })).toBeTruthy();
    expect(finderProblem({ date_from: '2031-02-01', date_to: '2031-02-01' })).toBeFalsy();
    expect(finderProblem({ folder_scope: 'tree', folder: ' / ' })).toBeTruthy();
    expect(finderProblem({ header_colour: '#abc' })).toBeTruthy();
    expect(finderProblem({ header_colour: '#aABBcC' })).toBeFalsy();
  });
  it('copies folder context into approved pictures without touching batch choices or draft receipts', () => {
    const scope = 'demo';
    const selections = draftKey(scope, ['folder-picks', null]);
    const command = draftKey(scope, ['original-save']);
    const book = {
      scope,
      values: new Map<string, unknown>([
        [selections, ['01']],
        [command, 'pending'],
      ]),
    };
    applyFolder(
      book,
      { folder: 'Shop / Bench', station: 'Assembly', tag: 'Move', order: 'changed' },
      'blue & gauge',
    );
    const get = (slot: string) => book.values.get(draftKey(scope, [slot]));
    expect(get('sop-view')).toBe('approved');
    expect(get('sop-pictures')).toBe(true);
    expect(get('sop-filters')).toMatchObject({
      station: 'Assembly',
      tag: 'Move',
      folder: 'Shop / Bench',
      folder_scope: 'tree',
      sort: 'recent',
    });
    expect(get('offset')).toBe(0);
    expect(get('search')).toBe('blue & gauge');
    expect(book.values.get(selections)).toEqual(['01']);
    expect(book.values.get(command)).toBe('pending');
  });
  it('keeps step counts and approved training rules independent of the picture', () => {
    const photo = { mime: 'image/png' as const, alt: 'Fixture', data: 'AQID' };
    for (const thumbnail of [null, photo]) {
      for (const [status, rule, count, words, required] of [
        ['approved', true, 2, ['2 pasos'], true],
        ['approved', false, 1, ['1 paso'], false],
        ['approved', false, 2, ['2 pasos'], false],
        ['approved', true, null, [], true],
        ['reviewing', true, 2, ['2 pasos'], false],
      ] as const) {
        const row: ProcedureSummary = {
          ...item,
          status,
          approvals: status === 'approved' ? 2 : 1,
          requires_reverification: rule,
          step_count: count,
          thumbnail,
        };
        const html = renderToStaticMarkup(
          createElement(
            UiLanguageContext.Provider,
            { value: 'es' },
            createElement(SopPictureList, {
              items: [row],
              supervise: status === 'reviewing',
              open: vi.fn(),
            }),
          ),
        );
        expect(html.includes('<img')).toBe(thumbnail !== null);
        expect(html).toContain('Shop / Bench · Move');
        expect(html.match(/\b\d+ pasos?\b/g) ?? []).toEqual(words);
        expect(html.includes('Debe reevaluarse la capacitación')).toBe(required);
        if (status === 'approved') expect(html).not.toContain('Example');
      }
    }
  });

  it('keeps people out of reader controls and shows real metadata when an image is absent', () => {
    const filters = (supervise: boolean) =>
      renderToStaticMarkup(
        createElement(SopFinder, {
          filters: {},
          change: vi.fn(),
          photos: true,
          choose: vi.fn(),
          batch: false,
          supervise,
        }),
      );
    expect(filters(true)).toContain('Created by');
    expect(filters(true)).toContain('Revision writer');
    expect(filters(true)).toContain('Accountable owner');
    expect(filters(false)).not.toContain('Accountable owner');
    expect(filters(false)).not.toContain('Created by');
    const render = (supervise: boolean) =>
      renderToStaticMarkup(
        createElement(
          UiLanguageContext.Provider,
          { value: 'es' },
          createElement(SopPictureList, { items: [item], supervise, open: vi.fn() }),
        ),
      );
    const grid = render(true);
    for (const label of [
      'Shop / Bench',
      'Move',
      'en revisión',
      '#792d3b',
      'A. Example',
      'B. Example',
      'C. Example',
    ])
      expect(grid).toContain(label);
    expect(grid).not.toContain('<img');
    expect(render(false)).not.toContain('Example');
  });
});
