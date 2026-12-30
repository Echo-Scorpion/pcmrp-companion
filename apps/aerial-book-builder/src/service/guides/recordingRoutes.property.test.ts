import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { systemIds, type SystemId } from '../companySystems';
import type { UserAccessResponse } from '../generated/types.gen';
import { canPreparePurchases, hasPermission, UserAccessContext } from '../userAccess';
import { preferredPages, workflowLabels, type Workflow } from '../workspacePages';
import { allowedShortcut } from '../workspaceShortcuts';
import { guideAccessFor } from './guideAccess';
import { catalogFor, type GuideCatalog } from './guideCatalog';
import { GuideModeContext } from './guideMode';
import { visibleGuides } from './guideVisibility';
import { PageHelp } from './PageHelp';
import { recording, recordingIds } from './recordings';
import { searchShelf } from './searchShelf';

const buyer: UserAccessResponse = {
  contract: 'companion-v1',
  context: { instance_id: 'practice', actor_sid: 'reader' },
  role: 'Operator',
  permissions: {
    assign_part_types: false, manage_part_types: false, manage_users: false, submit_suggestions: false,
    purchasing: true, prepare_purchases: true, approve_purchases: true, receive_purchases: true,
  },
  systems: { revision: '1', enabled: systemIds, supervised: systemIds },
};

function audience(enabled: SystemId[], supervised: SystemId[] = enabled): UserAccessResponse {
  return { ...buyer, systems: { revision: '1', enabled, supervised } };
}

const catalog = (actor: UserAccessResponse | null) => catalogFor(guideAccessFor(actor), actor);

function videos(library: GuideCatalog, page: Workflow, query = '') {
  return searchShelf(library, {
    shelf: 'videos', query, current: page, filter: page,
    goal: '', complete: new Set(), review: new Set(),
  });
}

function pageHelp(actor: UserAccessResponse | null, title: string) {
  return renderToStaticMarkup(createElement(UserAccessContext.Provider, { value: actor },
    createElement(GuideModeContext.Provider, {value:'service'}, createElement(PageHelp, {title}))));
}

it('resolves each workspace label to a visible overview recording on that same page', () => {
  const routes = Object.keys(workflowLabels) as Workflow[];
  const library = catalog(buyer);
  for (const page of routes) {
    const label = workflowLabels[page];
    expect(allowedShortcut({ page }, buyer), label).toBe(true);
    for (const pattern of [label, ' ' + label.toUpperCase().replaceAll(' ', '   ') + ' ']) {
      expect(preferredPages(routes, pattern), label).toEqual([page]);
    }
    expect(pageHelp(buyer, label)).toContain('Help for ' + label);
    const available = videos(library, page);
    const tours = available.items.filter((guide) => guide.kind === 'overview');
    expect(tours, label).toHaveLength(1);
    expect(tours[0].title).toBe(label + ' overview');
    expect(videos(library, page, tours[0].title).first?.id, label).toBe(tours[0].id);
    expect(available.items.every((item) => item.page === page && !!recording(item.id)), label).toBe(true);
    expect(available.videoCount).toBe(available.items.length);
  }
});

it('keeps optional recording destinations aligned with the menu across all enabled system subsets', () => {
  for (let mask = 0; mask < 2 ** systemIds.length; mask++) {
    const enabled = systemIds.filter((_, i) => mask & (1 << i));
    const user = audience(enabled);
    const lessons = visibleGuides(guideAccessFor(user));
    const pages = new Set(lessons.map((g) => g.page));
    for (const page of systemIds) {
      if (pages.has(page) !== allowedShortcut({ page }, user)) throw Error(page + ' mask ' + mask);
    }
    // Sales supplies the release even though the plan is shown under Planning.
    const planning = allowedShortcut({page:'sales'}, user) && allowedShortcut({page:'planning'}, user);
    if (lessons.some((g) => g.id === 'course-planning') !== planning) {
      throw Error('Planning without a matching sales route at mask ' + mask);
    }
    const training = allowedShortcut({page:'procedures'}, user) && allowedShortcut({page:'skills'}, user);
    for (const id of ['course-procedure-training', 'course-revision-followup']) {
      if (lessons.some((g) => g.id === id) !== training) throw Error(id + ' at mask ' + mask);
    }
  }
});

it('drops a withdrawn route from page Help, video filters, paths and recovery destinations', () => {
  for (const page of systemIds) {
    // Leave a stale supervisor bit behind to simulate a grant refresh.
    const actor = audience(systemIds.filter((p) => p !== page), systemIds);
    const library = catalog(actor);
    expect(pageHelp(actor, workflowLabels[page])).toBe('');
    expect(videos(library, page).count, page).toBe(0);
    expect(library.pages).not.toContain(page);
    expect(library.paths.flatMap((p) => p.lessons).some((g) => g.page === page), page).toBe(false);
    expect(library.recoveryIndex.some(({guide}) => guide.page === page), page).toBe(false);
  }
});

it('limits personal Skills videos to the learner when supervision changes independently', () => {
  for (const enabled of [false, true]) {
    for (const supervised of [false, true]) {
      const user = audience(enabled ? ['skills'] : [], supervised ? ['skills'] : []);
      const library = catalog(user);
      for (const title of ['Skills', 'My training', 'My course']) {
        expect(Boolean(pageHelp(user, title)), title).toBe(enabled);
      }
      const matches = videos(library, 'skills').items;
      expect(matches.some(g => g.id === 'course-learner')).toBe(enabled);
      expect(matches.some(g => g.id === 'course-training')).toBe(enabled && supervised);
      if (!supervised) expect(matches.map(g => g.id)).toEqual(enabled ? ['course-learner'] : []);
    }
  }
});

it('aligns the buying and BOM course list with actual preparation, approval, receiving and editing grants', () => {
  for (let mask = 0; mask < 32; mask++) {
    const user: UserAccessResponse = {
      ...buyer,
      permissions: {
        ...buyer.permissions,
        purchasing: !!(mask & 1), prepare_purchases: !!(mask & 2),
        approve_purchases: !!(mask & 4), receive_purchases: !!(mask & 8), edit_bom_drafts: !!(mask & 16),
      },
    };
    const ids = new Set(visibleGuides(guideAccessFor(user)).map((guide) => guide.id));
    const canBuy = canPreparePurchases(user, user) &&
      allowedShortcut({page:'quotes'}, user) &&
      allowedShortcut({page:'purchase-orders',queue:'approval'}, user) &&
      allowedShortcut({page:'purchase-orders',queue:'receiving'}, user);
    expect(ids.has('course-buying'), String(mask)).toBe(canBuy);
    expect(ids.has('course-bom-excel')).toBe(hasPermission(user, user, 'edit_bom_drafts'));
    expect(ids.has('course-book')).toBe(true);
  }
});

it('requires the full playback actor because a purchasing operator cannot open the BOM editing movie', () => {
  const unavailable = (actor: UserAccessResponse) => {
    const library = catalog(actor);
    return recordingIds.filter((id) => !library.byId.has(id));
  };
  expect(unavailable(buyer)).toEqual(['course-bom-excel']);
  expect(unavailable({...buyer, role:'Administrator'})).toEqual([]);
  expect(unavailable({...buyer, permissions:{...buyer.permissions, edit_bom_drafts:true}})).toEqual([]);
});
