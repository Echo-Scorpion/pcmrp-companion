import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { systemCatalog, systemIds } from '../companySystems';
import type { UserAccessResponse } from '../generated/types.gen';
import { UserAccessContext } from '../userAccess';
import { guideAccessFor } from './guideAccess';
import { catalogFor } from './guideCatalog';
import { findGuides, indexGuides } from './guideSearch';
import type { GuidePage } from './guide';
import GuideLibrary from './GuideLibrary';
import { GuideModeContext } from './guideMode';
import { PageHelp, RecoveryHelp } from './PageHelp';
import { guides } from './library';
import { visibleGuides } from './guideVisibility';
import { GuideProgress } from './progress';
import { helpRequest, recoveryTopics } from './recovery';

const pilot: UserAccessResponse = {
  contract: 'companion-v1',
  context: { instance_id: 'site', actor_sid: 'reader' },
  role: 'Operator',
  permissions: {
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
    purchasing: false,
  },
  systems: { revision: '1', enabled: ['kanban', 'skills', 'lead-times'], supervised: [] },
};

beforeEach(() => {
  const marks = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => marks.get(key) ?? null,
    setItem: (key: string, value: string) => marks.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

function library(
  access: UserAccessResponse | null,
  detail?: unknown,
  current: GuidePage = 'basics',
) {
  return renderToStaticMarkup(
    createElement(
      UserAccessContext.Provider,
      { value: access },
      createElement(GuideLibrary, {
        current,
        systems: guideAccessFor(access),
        profile: access ? 'site/reader' : undefined,
        request: helpRequest(detail),
        workspaceMode: 'service',
        dismiss: () => {},
      }),
    ),
  );
}

it('keeps setup and traditional guides available without optional systems', () => {
  const html = library(null);
  expect(html.includes('Employee setup')).toBe(true);
  expect(html.includes('Purchase order approvals')).toBe(true);
  expect(html.includes(guides.find((g) => g.id === 'rollout-systems')!.title)).toBe(true);
  for (const id of systemIds) expect(html.includes('value="' + id + '"'), id).toBe(false);
  expect(library(null, { query: 'setup incomplete' }).includes('Check the connection')).toBe(true);
});

it('filters paths, page labels, lookup, recovery steps and related lessons by effective access', () => {
  const html = library(pilot, {}, 'kanban');
  expect(html.includes('Kanban overview')).toBe(true);
  expect(html.includes('aria-label="Kanban progress"')).toBe(true);
  expect(html.includes('Cards, procedures and training')).toBe(false);
  expect(html.includes('Orders, jobs and picks')).toBe(false);
  expect(html.includes('Skills overview')).toBe(false);
  expect(html.includes('Lead Times overview')).toBe(false);
  expect(library(pilot, { query: 'My Work overview' }).includes('My Work overview</strong>')).toBe(
    false,
  );
  const stale = library(pilot, { pageOnly: true }, 'dispatch');
  expect(stale.includes('My Work overview')).toBe(false);
  expect(stale.match(/<details class="guide-topic"[^>]*>/)?.[0]).toContain('open');
  const denied = library(pilot, { recovery: 'trouble-dispatch' });
  expect(denied.includes('guide-reader')).toBe(false);
  const article = library(pilot, { recovery: 'trouble-kanban' }, 'kanban');
  expect(article.includes('aria-current="step"')).toBe(true);
  expect(article.includes(guides.find((g) => g.id === 'use-procedures')!.title)).toBe(false);
});

it('shows an operator who can cancel a bin refill and how Buy, Make and Move differ', () => {
  const desk = catalogFor(guideAccessFor(pilot), pilot);
  const index = indexGuides(desk.guides, { captions: false });
  for (const query of ['cancel bin refill', 'mark work arranged', 'mark move arranged']) {
    expect(findGuides(index, query, 'kanban')[0]?.id, query).toBe('use-kanban');
    expect(findGuides(desk.manualIndex, query, 'kanban')[0]?.id, query).toBe('handbook-use-kanban');
  }
  for (const query of ['refill already open', 'wrong part refill', 'cancel bin refill']) {
    const hit = findGuides(desk.recoveryIndex, query, 'kanban')[0];
    expect(hit?.recovery?.key, query).toBe('trouble-kanban');
    expect(hit?.steps).toHaveLength(1);
    const [heading, detail] = hit.steps[0];
    expect(heading).toBe('Check the other bin');
    expect(detail).toContain('Verify original save');
    expect(detail).toMatch(/request number.*Kanban supervisor.*does not stop a move or order/);
    expect(detail).toMatch(/Cancel this request.*Reason.*Cancel request/);
  }
  const written = desk.chapters
    .get('handbook-use-kanban')!
    .steps.map(([, text]) => text)
    .join(' ');
  expect(written).toMatch(/Kanban supervisor.*Cancel this request.*Reason.*Cancel request/);
  expect(written).toMatch(/Mark reordered.*Mark work arranged.*Mark move arranged/);
  const follow = desk.byId
    .get('use-kanban')!
    .steps.find(([title]) => title === 'Follow up with supply')![1];
  expect(follow).toMatch(/Buy.*Kanban supervisor with Purchasing access.*Check open orders/);
  expect(follow).toMatch(
    /supervisor chooses.*Mark reordered.*Mark work arranged.*Mark move arranged/,
  );
  expect(follow).toMatch(/Purchasing access.*Update supply details.*no order line is linked/);
});

it('hides completion on revocation and preserves it for a later grant', () => {
  const allowed = visibleGuides(guideAccessFor(pilot));
  const reader = new GuideProgress('site/reader', 'service', allowed);
  reader.mark('use-kanban', true);
  reader.mark('find-part', true);
  const denied = new GuideProgress('site/reader', 'service', visibleGuides([]));
  expect(denied.read().complete).toEqual(new Set(['find-part']));
  expect(denied.changed('companion.guides.v2/service/site/reader/use-kanban')).toBe(false);
  denied.mark('use-kanban', false);
  expect(reader.read().complete).toEqual(new Set(['find-part', 'use-kanban']));
});

it('shows page and warning buttons for the same systems as their actual lessons', () => {
  for (const id of systemIds) {
    const topics = recoveryTopics.filter((t) =>
      guides.some((g) => g.page === id && g.id === t.guide),
    );
    expect(topics.length, id).toBeGreaterThan(0);
    const html = renderToStaticMarkup(
      createElement(
        UserAccessContext.Provider,
        { value: pilot },
        createElement(
          GuideModeContext.Provider,
          { value: 'service' },
          createElement(PageHelp, { title: systemCatalog[id][0] }),
          ...topics.map((topic) =>
            createElement(RecoveryHelp, { key: topic.key, topic: topic.key }),
          ),
        ),
      ),
    );
    expect(html.includes('guide-page-help'), id).toBe(id === 'kanban' || id === 'skills');
    expect(html.match(/guide-recovery-help/g) ?? [], id).toHaveLength(
      id === 'kanban' ? topics.length : 0,
    );
  }
});

it('opens the personal Skills page without exposing the supervisor recovery article', () => {
  const page = library(pilot, { pageOnly: true }, 'skills');
  expect(page).toContain('Complete your training and check your result');
  expect(page).not.toContain('Skills overview');
  expect(library(pilot, { recovery: 'trouble-skills' }, 'skills')).not.toContain('guide-reader');
  const coach = { ...pilot, systems: { ...pilot.systems!, supervised: ['skills' as const] } };
  expect(library(coach, { recovery: 'trouble-skills' }, 'skills')).toContain('aria-current="step"');
});
