import { describe, expect, it } from 'vitest';
import { CORE_HOME, CORE_NAVIGATION, resolveCorePath } from '../lib/coreNavigation';
import { localeCodes } from '../localization/locales';
import { systemIds, type SystemId } from './companySystems';
import type { UserAccessResponse } from './generated/types.gen';
import { uiText } from './interfaceLanguage';
import { personalMenu } from './menuDefault';
import { bomMenu, sidebarFor, visibleDepartments } from './workspaceMenu';
import { preferredPages, workflowLabels, type Workflow } from './workspacePages';
import {
  allowedShortcut,
  displayShortcut,
  restoreShortcuts,
  systemAccessFor,
  toggleShortcut,
  type Shortcut,
} from './workspaceShortcuts';
import { findTasks, taskExamples } from './workspaceTasks';

const access: UserAccessResponse = {
  contract: 'companion-v1',
  context: { instance_id: 'example', actor_sid: 'Pat' },
  role: 'Operator',
  permissions: {
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
    purchasing: true,
    prepare_purchases: true,
    approve_purchases: true,
    receive_purchases: true,
    edit_bom_drafts: true,
    release_boms: true,
  },
  systems: { revision: '1', enabled: systemIds, supervised: systemIds },
};
const pages = Object.keys(workflowLabels) as Workflow[];

describe('Employee navigation properties', () => {
  it('restores only the five current module paths with their original query and fragment', () => {
    const live = [
      '/production/books',
      '/production/one-off-production-orders',
      '/production/one-off-work-orders',
      '/inventory',
      '/engineering/drawings',
    ];
    expect(CORE_NAVIGATION.map(({ path }) => path)).toEqual(live);
    expect(CORE_HOME).toBe('/production/books');
    for (const path of [...live, '/schedule', '/mrp', '/decals', '/dashboard', '/production']) {
      for (const before of ['', '/', ' ', '/retired']) {
        for (const after of ['', '/legacy', '2', '/']) {
          for (const suffix of ['', '?search=FAB-001', '#order-2', '?part=A%20B#row']) {
            const route = before + path + after;
            const target = route + suffix;
            expect(resolveCorePath(target)).toBe(
              live.includes(route) ? target : '/production/books',
            );
          }
        }
      }
    }
    for (const invalid of [null, false, 1, [], ['/inventory'], { path: '/inventory' }])
      expect(resolveCorePath(invalid)).toBe('/production/books');
  });

  it('accepts a personal default only for the matching service sign-in and a real menu value', () => {
    const owner = 'example/Pat';
    const values: unknown[] = [
      null,
      'top',
      'side',
      'compact',
      '',
      false,
      0,
      'TOP',
      'constructor',
      '__proto__',
      [],
      ['top'],
      ['compact'],
      {},
      { layout: 'side' },
    ];
    for (const profile of [owner, 'other/Pat', 'example/Sam', undefined]) {
      for (const mode of ['service', 'practice', 'preview'] as const) {
        for (const layout of values) {
          for (const revision of [
            null,
            '1',
            '9223372036854775807',
            '0',
            '01',
            '9223372036854775808',
          ]) {
            const settings = {
              default_menu: layout,
              menu_revision: revision,
            } as UserAccessResponse['personal_settings'];
            const validRevision = revision === '1' || revision === '9223372036854775807';
            const valid =
              profile === owner &&
              mode === 'service' &&
              (layout === null
                ? validRevision || revision === null
                : validRevision && ['top', 'side', 'compact'].some((value) => value === layout));
            expect(
              personalMenu(profile, mode, { context: access.context, personal_settings: settings }),
              JSON.stringify([profile, mode, layout, revision]),
            ).toEqual(valid ? settings : undefined);
          }
        }
      }
    }
  });

  it('round trips every accepted pin after each edit even when JSON escapes long filter names', () => {
    for (const fill of ['X', '"', '\\', '\u0001']) {
      for (const count of [1, 66, 67, 78, 79, 95, 96]) {
        let pins: Shortcut[] = [];
        for (let pin = 0; pin < 6; pin++) {
          const types = Array.from({ length: count }, (_, index) =>
            (pin + '-' + index).padEnd(128, fill),
          );
          pins = toggleShortcut(pins, { page: 'shortages', types });
          expect(pins).toHaveLength(pin + 1);
          const encoded = JSON.stringify(pins);
          expect(
            JSON.stringify(restoreShortcuts(encoded)) === encoded,
            JSON.stringify({ fill, count, pins: pin + 1, length: encoded.length }),
          ).toBe(true);
        }
      }
    }
  });

  it('opens the exact page across page order, whitespace, case and equivalent Unicode spellings', () => {
    const failures: string[] = [];
    for (const locale of localeCodes) {
      const t = uiText(locale);
      const localized = (page: Workflow) => t(workflowLabels[page]);
      expect(new Set(pages.map(localized)).size, locale).toBe(pages.length);
      for (const page of pages) {
        const label = localized(page);
        for (const order of [pages, [...pages].reverse()]) {
          for (const query of [
            label,
            '  ' + label.toLowerCase().replace(/\s+/g, '\t ') + '  ',
            label.normalize('NFD'),
          ]) {
            const direct = preferredPages(order, query, undefined, localized);
            const results = findTasks(query, order, access, undefined, localized, t).map(
              (task) => task.page,
            );
            if (direct.join() !== page || results.join() !== page)
              failures.push(JSON.stringify({ locale, page, query, direct, results }));
          }
        }
      }
    }
    expect(failures.slice(0, 8)).toEqual([]);
  });

  it('routes every authored search example to the same permitted destinations in every interface language', () => {
    const expected = [
      ['books'],
      ['inventory', 'bom-editor'],
      ['purchase-orders'],
      ['kanban', 'purchase-orders'],
      ['drawings'],
    ];
    for (const locale of localeCodes) {
      const t = uiText(locale);
      for (const [index, key] of taskExamples.entries()) {
        const found = findTasks(
          t(key),
          pages,
          access,
          undefined,
          (page) => t(workflowLabels[page]),
          t,
        );
        expect(
          found.map((task) => task.page),
          locale + ' ' + key,
        ).toEqual(expected[index]);
      }
    }
  });

  it('keeps both menus in the same department and order for every employee system subset', () => {
    // The flat directory and the nested top menu have different structures.
    // Spell out the expected departments independently of the system catalog.
    const optional = [
      'dispatch',
      'picking',
      'kanban',
      'procedures',
      'skills',
      'planning',
      'sales',
      'lead-times',
      'documents',
      'forms',
      'agent-api',
    ] as const satisfies readonly SystemId[];
    expect([...systemIds].sort()).toEqual([...optional].sort());
    for (let mask = 0; mask < 2 ** optional.length; mask++) {
      for (const purchasing of [false, true]) {
        const enabled = optional.filter((_, bit) => mask & (1 << bit));
        const granted = enabled.filter((id) => id !== 'lead-times' || purchasing);
        const expected = [
          ['Workspace', 'inventory'],
          [
            'Production',
            'books',
            'reports',
            'work-orders',
            'shortages',
            ...granted.filter((id) =>
              ['dispatch', 'picking', 'kanban', 'skills', 'planning'].includes(id),
            ),
          ],
          [
            'Purchasing',
            'mrp',
            'quotes',
            'purchase-orders',
            ...granted.filter((id) => id === 'lead-times'),
          ],
          [
            'Engineering',
            'drawings',
            'parts',
            'bom-editor',
            'bom-bulk',
            'ecns',
            'vault',
            ...granted.filter((id) => id === 'procedures' || id === 'documents' || id === 'forms'),
          ],
          ...(granted.includes('sales') ? [['Sales', 'sales']] : []),
          ...(granted.includes('agent-api') ? [['Connections', 'agent-api']] : []),
        ];
        for (const grants of [enabled, [...enabled, ...enabled].reverse()]) {
          const employee = {
            ...access,
            permissions: { ...access.permissions, purchasing },
            systems: { revision: '1', enabled: grants, supervised: [] },
          };
          const departments = visibleDepartments(systemAccessFor(employee));
          const side = sidebarFor(departments).map((group) => [
            group.label,
            ...group.pages.map((p) => p.id),
          ]);
          const top = departments.map((group) => [
            group.label,
            ...group.pages.flatMap((p) =>
              p.id === 'bom-editor' ? bomMenu.map(([id]) => id) : [p.id],
            ),
          ]);
          if (
            JSON.stringify(side) !== JSON.stringify(expected) ||
            JSON.stringify(top) !== JSON.stringify(expected.slice(1))
          ) {
            expect({ side, top }, JSON.stringify({ grants, purchasing })).toEqual({
              side: expected,
              top: expected.slice(1),
            });
          }
        }
      }
    }
  });

  it('keeps purchasing and engineering actions behind their own grants when other permissions change', () => {
    for (let mask = 0; mask < 128; mask++) {
      const [purchasing, prepare, approve, receive, edit, release, admin] = Array.from(
        { length: 7 },
        (_, bit) => !!(mask & (1 << bit)),
      );
      const employee: UserAccessResponse = {
        ...access,
        role: admin ? 'Administrator' : 'Operator',
        permissions: {
          ...access.permissions,
          purchasing,
          prepare_purchases: prepare,
          approve_purchases: approve,
          receive_purchases: receive,
          edit_bom_drafts: edit,
          release_boms: release,
        },
      };
      const requests: [string, Shortcut, boolean][] = [
        ['order a part', { page: 'purchase-orders' }, purchasing && prepare],
        ['request a quote', { page: 'quotes' }, purchasing && prepare],
        ['print a box label', { page: 'purchase-orders' }, purchasing && receive],
        ['receive a PO', { page: 'purchase-orders', queue: 'receiving' }, purchasing && receive],
        ['approve a PO', { page: 'purchase-orders', queue: 'approval' }, purchasing && approve],
        ['review an ECN', { page: 'ecns', queue: 'ecn_review' }, release],
        ['create a part', { page: 'parts' }, edit],
      ];
      for (const [query, target, granted] of requests) {
        const found = findTasks(query, pages, employee).map(({ page, queue }) =>
          queue ? { page, queue } : { page },
        );
        expect(found, query + ' ' + mask).toEqual(granted || admin ? [target] : []);
        if (target.queue) expect(allowedShortcut(target, employee)).toBe(granted || admin);
      }
      expect(allowedShortcut({ page: 'purchase-orders', queue: 'follow_up' }, employee)).toBe(
        admin || (purchasing && (receive || approve)),
      );
      expect(allowedShortcut({ page: 'ecns', queue: 'ecn_send' }, employee)).toBe(admin || release);
    }
  });

  it('keeps personal training separate from supervisor searches and honors system revocation', () => {
    for (const role of ['Operator', 'Administrator'] as const) {
      for (const enabled of [[], ['skills']] as SystemId[][]) {
        for (const supervised of [[], ['skills']] as SystemId[][]) {
          const employee = { ...access, role, systems: { revision: '1', enabled, supervised } };
          const personal = !!enabled.length,
            team = personal && !!supervised.length;
          for (const [query, visible] of [
            ['my training', personal],
            ['training slip', personal],
            ['who is trained', team],
            ['training matrix', team],
          ] as const) {
            const found = findTasks(query, pages, employee);
            expect(
              found.map((task) => task.page),
              query,
            ).toEqual(visible ? ['skills'] : []);
            if (visible)
              expect(found[0].supervise).toBe(
                query.startsWith('my ') || query === 'training slip' ? undefined : 'skills',
              );
          }
          expect(allowedShortcut({ page: 'skills' }, employee)).toBe(personal);
        }
      }
    }
  });

  it('accepts each printed top menu label as a search in the selected language', () => {
    const failures: string[] = [];
    for (const locale of localeCodes) {
      const t = uiText(locale);
      const localized = (id: Workflow) => t(workflowLabels[id]);
      for (const [key, target] of [
        ['MRP', ['mrp']],
        ['Quotes', ['quotes']],
        ['BOMs', ['bom-editor', 'bom-bulk']],
      ] as const) {
        for (const label of [t(key), t(key).normalize('NFD')]) {
          const actual = findTasks(label, pages, access, undefined, localized, t).map(
            (task) => task.page,
          );
          if (actual.join() !== target.join())
            failures.push(JSON.stringify({ locale, key, label, actual }));
        }
      }
    }
    expect(failures.slice(0, 8)).toEqual([]);
  });

  it('preserves the six ordered pins through additions, equivalent filters, rejection and removal', () => {
    const choices: Shortcut[] = [
      { page: 'inventory' },
      { page: 'books' },
      { page: 'quotes' },
      { page: 'mrp', types: ['B', 'A', 'A'] },
      { page: 'shortages', types: ['A'] },
      { page: 'purchase-orders', queue: 'approval' },
      { page: 'ecns', queue: 'ecn_review' },
      { page: 'mrp', types: ['A', 'B'] },
      { page: 'mrp', types: ['C'] },
      { page: 'books', types: ['A'] },
      { page: 'inventory', queue: 'approval' },
      { page: 'mrp', types: Array(97).fill('too many') },
      { page: 'shortages', types: ['X'.repeat(129)] },
    ];
    const normal: Shortcut = { page: 'mrp', types: ['A', 'B'] };
    const ids = [0, 1, 2, 3, 4, 5, 6, 3, 8, -1, -1, -1, -1];
    for (let offset = 0; offset < choices.length; offset++)
      for (let stride = 1; stride < choices.length; stride++) {
        const selected = new Set<number>();
        let pins: Shortcut[] = [];
        for (let step = 0; step < choices.length * 2; step++) {
          const index = (offset + step * stride) % choices.length;
          const id = ids[index];
          if (id >= 0 && !selected.delete(id) && selected.size < 6) selected.add(id);
          const expected = Array.from(selected, (n) => (n === 3 ? normal : choices[n]));
          const before = JSON.stringify(pins);
          const next = toggleShortcut(pins, choices[index]);
          expect(JSON.stringify(pins)).toBe(before);
          expect(next).toEqual(expected);
          pins = restoreShortcuts(JSON.stringify(next));
          expect(pins).toEqual(expected);
        }
      }
  });

  it('admits only a queue paired with its own page at storage and activation time', () => {
    for (const queue of ['approval', 'follow_up', 'receiving', 'ecn_review', 'ecn_send'] as const) {
      for (const page of pages) {
        const item = { page, queue };
        const rightPage =
          page === (['ecn_review', 'ecn_send'].includes(queue) ? 'ecns' : 'purchase-orders');
        expect(restoreShortcuts(JSON.stringify([item]))).toEqual(rightPage ? [item] : []);
        expect(allowedShortcut(item, access), page + ' ' + queue).toBe(rightPage);
      }
    }
  });

  it('keeps pinned names localized without translating the saved part type values', () => {
    const saved: Shortcut = { page: 'shortages', types: ['Save', 'Settings', 'FAB-001'] };
    const savedText = JSON.stringify(saved);
    const queues = [
      ['approval', 'Review purchase orders'],
      ['follow_up', 'Check posting results'],
      ['receiving', 'Check delivery'],
      ['ecn_review', 'Review ECNs'],
      ['ecn_send', 'Check ECN delivery'],
    ] as const;
    for (const locale of localeCodes) {
      const t = uiText(locale);
      for (const page of pages) expect(displayShortcut({ page }, t)).toBe(t(workflowLabels[page]));
      for (const [queue, key] of queues)
        expect(
          displayShortcut(
            { page: queue.startsWith('ecn_') ? 'ecns' : 'purchase-orders', queue },
            t,
          ),
        ).toBe(t(key));
      expect(displayShortcut(saved, t)).toBe(t('Shortages') + ' · Save, Settings, FAB-001');
      expect(JSON.stringify(saved)).toBe(savedText);
    }
  });

  it('requires an explicit grant and a real supervisor list for restricted task actions', () => {
    for (const value of ['false', 1, [], ['true'], {}, null, undefined]) {
      const malformed = {
        ...access,
        permissions: {
          ...access.permissions,
          approve_purchases: value,
          receive_purchases: value,
          release_boms: value,
        },
      } as unknown as UserAccessResponse;
      for (const query of ['approve a PO', 'receive a PO', 'review an ECN'])
        expect(findTasks(query, pages, malformed), query + ' ' + JSON.stringify(value)).toEqual([]);
    }
    for (const supervised of ['skills', 'other-skills', null, undefined, 1, {}]) {
      const malformed = {
        ...access,
        systems: { revision: '2', enabled: ['skills'], supervised },
      } as unknown as UserAccessResponse;
      expect(findTasks('who is trained', pages, malformed)).toEqual([]);
      expect(findTasks('my training', pages, malformed).map((m) => m.page)).toEqual(['skills']);
    }
  });

  it('never selects the first directory page from a query made only of separators', () => {
    for (const a of ['*', '&', '\u0301']) {
      for (const b of ['', '*', '&', '  ', '\u0301']) {
        const query = ' ' + a + ' ' + b;
        expect(preferredPages(pages, query)).toEqual([]);
        expect(findTasks(query, pages, access)).toEqual([]);
      }
    }
    expect(preferredPages(pages, ' ')).toEqual(pages);
    expect(findTasks('PO & receiving', pages, access).map((task) => task.page)).toEqual([
      'purchase-orders',
    ]);
  });
});
