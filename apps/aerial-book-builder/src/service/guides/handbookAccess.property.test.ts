import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { systemCatalog, systemIds } from '../companySystems';
import type { UserAccessResponse } from '../generated/types.gen';
import { UserAccessContext } from '../userAccess';
import { guideAccessFor } from './guideAccess';
import { catalogFor, type GuideCatalog } from './guideCatalog';
import { GuideModeContext } from './guideMode';
import { guides } from './library';
import { PageHelp, RecoveryHelp } from './PageHelp';
import { GuideProgress } from './progress';
import { recoveryTopics } from './recovery';
import { searchShelf } from './searchShelf';

afterEach(() => vi.unstubAllGlobals());

function profile(grants: readonly string[], admin = false): UserAccessResponse {
  return {
    contract: 'companion-v1',
    context: { instance_id: 'test', actor_sid: 'reader' },
    role: admin ? 'Administrator' : 'Operator',
    permissions: {
      assign_part_types: false,
      manage_part_types: false,
      manage_users: false,
      submit_suggestions: false,
      purchasing: grants.includes('purchasing'),
      prepare_purchases: grants.includes('prepare_purchases'),
      approve_purchases: grants.includes('approve_purchases'),
      receive_purchases: grants.includes('receive_purchases'),
      edit_bom_drafts: grants.includes('edit_bom_drafts'),
    },
    systems: {
      revision: '1',
      enabled: systemIds.filter((id) => grants.includes(id)),
      supervised: systemIds.filter((id) => grants.includes('supervise:' + id)),
    },
  };
}

function catalog(access: UserAccessResponse) {
  return catalogFor(guideAccessFor(access), access);
}

function subsets(fields: string[]) {
  let rows: string[][] = [[]];
  for (const field of fields) rows = rows.flatMap((row) => [row, [...row, field]]);
  return rows;
}

function exposed(shelf: GuideCatalog) {
  return new Set([
    ...shelf.reading.map((guide) => guide.id),
    ...shelf.byId.keys(),
    ...shelf.chapters.keys(),
    ...shelf.courses.map((course) => course.id),
    ...shelf.paths.flatMap((path) => path.lessons.map((lesson) => lesson.id)),
    ...shelf.words.flatMap((word) => word.chapters.map((item) => item.id)),
    ...shelf.manual.flatMap((item) => item.related ?? []),
    ...[...shelf.index, ...shelf.manualIndex, ...shelf.recoveryIndex].map(({ guide }) => guide.id),
  ]);
}

it('all subsets of a course’s own prerequisites agree across search, paths and saved progress', () => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  const open = (shelf: GuideCatalog) => new GuideProgress('test/reader', 'service', shelf.reading);
  for (const { id, page, title, course } of guides.filter((guide) => guide.course)) {
    const required = new Set<string>(course!.needs);
    if (systemIds.some((system) => system === page)) required.add(page);
    // A stale duty alone cannot grant access to a disabled system.
    for (const need of course!.needs ?? []) {
      if (need.startsWith('supervise:')) required.add(need.slice('supervise:'.length));
    }
    const allowed = catalog(profile([...required]));
    open(allowed).mark(id, true);
    for (const grants of subsets([...required])) {
      const label = id + ' with ' + grants.join(', ');
      const full = grants.length === required.size;
      const shelf = catalog(profile(grants));
      const reader = open(shelf);
      const results = searchShelf(shelf, {
        shelf: 'courses',
        query: title,
        current: page,
        filter: '',
        goal: '',
        complete: reader.read().complete,
        review: new Set(),
      });
      expect(exposed(shelf).has(id), label).toBe(full);
      expect(
        results.items.some((item) => item.id === id),
        label,
      ).toBe(full);
      expect(results.first?.id === id, label).toBe(full);
      expect(reader.read().complete.has(id), label).toBe(full);
      if (!full) reader.mark(id, false);
      expect(open(allowed).read().complete.has(id), label).toBe(true);
    }
  }
}, 15_000);

it('every page and warning button follows revocation, including stale supervisor duties', () => {
  const bool = [false, true];
  for (const system of systemIds) {
    const topics = recoveryTopics.filter((topic) =>
      guides.some((guide) => guide.page === system && guide.id === topic.guide),
    );
    expect(topics.length, system).toBeGreaterThan(0);
    for (const enabled of bool)
      for (const supervisor of bool)
        for (const buyer of bool) {
          const grants = [
            ...(enabled ? [system] : []),
            ...(supervisor ? ['supervise:' + system] : []),
            ...(buyer ? ['purchasing'] : []),
          ];
          const access = profile(grants);
          const shelf = catalog(access);
          const available = enabled && (system !== 'lead-times' || buyer);
          const label = system + ' given ' + grants.join(', ');
          const render = (node: ReactNode) =>
            renderToStaticMarkup(
              createElement(
                UserAccessContext.Provider,
                { value: access },
                createElement(GuideModeContext.Provider, { value: 'service' }, node),
              ),
            );
          expect(
            Boolean(render(createElement(PageHelp, { title: systemCatalog[system][0] }))),
            label,
          ).toBe(available);
          expect(shelf.pages.includes(system), label).toBe(available);
          const ids = exposed(shelf);
          for (const topic of topics) {
            const permitted = available && (system !== 'skills' || supervisor);
            expect(Boolean(render(createElement(RecoveryHelp, { topic: topic.key }))), label).toBe(
              permitted,
            );
            expect(ids.has(topic.guide), label).toBe(permitted);
            expect(
              shelf.recoveryIndex.some(({ guide }) => guide.recovery?.key === topic.key),
              label,
            ).toBe(permitted);
          }
          if (!available) {
            expect(
              shelf.reading.filter((item) => item.page === system),
              label,
            ).toEqual([]);
            expect(
              shelf.words.flatMap((word) => word.chapters).some((item) => item.page === system),
              label,
            ).toBe(false);
          }
        }
  }
}, 15_000);

it('removing one menu grant cannot leave a hidden lesson in handbook links or cause new results', () => {
  const all = [...systemIds, ...systemIds.map((id) => 'supervise:' + id)];
  for (const admin of [false, true]) {
    const full = catalog(profile([...all, 'purchasing', 'prepare_purchases'], admin));
    for (const removed of [...all, 'purchasing', 'prepare_purchases']) {
      const kept = [...all, 'purchasing', 'prepare_purchases'].filter((item) => item !== removed);
      const reduced = catalog(profile(kept, admin));
      const reachable = exposed(reduced);
      expect(
        [...reachable].filter((id) => !full.byId.has(id)),
        removed,
      ).toEqual([]);
      expect(
        [...reachable].filter((id) => !reduced.byId.has(id)),
        removed,
      ).toEqual([]);
      for (const word of reduced.words) {
        expect(word.chapters.length, word.name).toBeGreaterThan(0);
        expect(
          word.chapters.every((item) => reduced.chapters.has(item.id)),
          word.name,
        ).toBe(true);
      }
      for (const { id, page, chapter } of full.manual) {
        if (
          page === removed ||
          (chapter.supervisor && removed === 'supervise:' + page) ||
          (chapter.additional === 'documents' && removed === 'documents') ||
          (chapter.additional === 'prepare_purchases' &&
            !admin &&
            (removed === 'purchasing' || removed === 'prepare_purchases'))
        ) {
          expect(reachable.has(id), removed + ' / ' + id).toBe(false);
        }
      }
    }
  }
}, 15_000);
