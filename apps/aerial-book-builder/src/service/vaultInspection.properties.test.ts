import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import VaultInspector from './VaultInspector';
import { VaultBrowserSession } from './vaultSession';
import type { VaultDetail, VaultLink } from './vaultDetail';

const session = 'a'.repeat(32);
const ready = { status: 'ready', session };
const pin = { kind: 'item', id: '13', master: '10', name: 'Pin', version: 3 } as const;
const mount = { kind: 'item', id: '22', master: '20', name: 'Mount', version: 2 } as const;
const folder = { ...ready, path: [{ name: '$', id: '1' }], folders: [], files: [] };
const login = {
  ...folder,
  detailVersion: 2,
  bomViews: true,
  identity: { user: 'Operator', server: 'Demo', vault: 'Training' },
};
type Packet = Record<string, string>;

async function openItem(read: (p: Packet) => object) {
  const requests: Packet[] = [];
  const browser = new VaultBrowserSession(async (packet) => {
    requests.push(packet);
    if (packet.action === 'connect') return login;
    if (packet.action === 'check') return ready;
    if (packet.action === 'folder') return folder;
    if (packet.action === 'item_search') return { ...ready, items: [pin] };
    if (packet.action === 'item_detail') {
      return {
        ...ready,
        detail: {
          subject: packet.id === pin.id ? pin : mount,
          section: packet.section,
          view: packet.view,
          properties: [],
          links: [],
          coverage: 'complete',
          ...read(packet),
        },
      };
    }
    return { status: 'closed' };
  });
  await browser.connect();
  await browser.switchMode('items');
  await browser.search(pin.name, true);
  await browser.select(pin);
  return { browser, requests };
}

function shown(browser: VaultBrowserSession) {
  const { inspection, versions, detailsEnabled, busy } = browser.get();
  if (!inspection) throw new Error('Missing inspection');
  return renderToStaticMarkup(
    createElement(VaultInspector, {
      session: browser,
      inspection,
      versions,
      detailsEnabled,
      busy,
      owner: {
        context: {
          actor_sid: 'S-1-5-21-1-2-3-1001',
          instance_id: '11111111-1111-4111-8111-111111111111',
        },
        onAccessLost: () => {},
      },
    }),
  );
}

it('preserves the selected Vault BOM view through non-BOM tabs without sending it to those tabs', async () => {
  for (const from of ['uses', 'parents'] as const) {
    for (const to of ['uses', 'parents'] as const) {
      for (const mode of ['saved', 'current'] as const) {
        for (const via of [
          ['properties'],
          ['files'],
          ['versions'],
          ['files', 'properties', 'versions'],
        ] as const) {
          const { browser, requests } = await openItem(() => ({}));
          await browser.section(from);
          await browser.bomView(mode);
          for (const tab of via) {
            await browser.section(tab);
            expect(requests.at(-1)).toEqual({
              action: 'item_detail',
              session,
              id: pin.id,
              section: tab,
            });
          }
          await browser.section(to);
          expect(requests.at(-1)).toEqual({
            action: 'item_detail',
            session,
            id: pin.id,
            section: to,
            view: mode,
          });
          expect(browser.get().inspection?.detail?.view).toBe(mode);
          await browser.bomView(mode === 'saved' ? 'current' : 'saved');
          expect(browser.get().inspection?.detail?.view).not.toBe(mode);
        }
      }
    }
  }
});

it('checks the reverse Vault link only against the current parent evidence actually viewed', async () => {
  const cases = [
    'exact',
    'other iteration',
    'other master',
    'other version',
    'empty',
    'more',
    'withheld',
    'unavailable',
    'direct',
  ];
  for (const origin of ['current', 'saved', 'earlier'] as const) {
    for (const result of cases) {
      const { browser, requests } = await openItem((p) => {
        if (p.section === 'parents' && p.id === pin.id) {
          return {
            view: origin === 'earlier' ? 'earlier' : p.view,
            links: [{ relation: 'Parent item', subject: mount }],
          };
        }
        if (p.section !== 'uses') return {};
        if (result === 'empty') return {};
        if (result === 'more') return { more: 'b'.repeat(32) };
        if (result === 'withheld' || result === 'unavailable') return { coverage: result };
        const subject = {
          ...pin,
          id: result === 'other iteration' ? '12' : pin.id,
          master: result === 'other master' ? '40' : pin.master,
          version: result === 'other version' ? 4 : pin.version,
        };
        return {
          coverage: result === 'direct' ? 'partial' : 'complete',
          links: [{ relation: result === 'direct' ? 'Direct BOM link' : 'BOM component', subject }],
        };
      });
      await browser.section('parents');
      if (origin === 'saved') await browser.bomView('saved');
      await browser.follow(browser.get().inspection!.detail!.links[0]);
      const firstView = origin === 'current' ? 'current' : 'saved';
      expect(requests.at(-1)).toEqual({
        action: 'item_detail',
        id: mount.id,
        session,
        section: 'parents',
        view: firstView,
      });
      await browser.section('uses');
      expect(browser.get().inspection?.detail?.view).toBe(firstView);
      if (firstView === 'saved') await browser.bomView('current');
      const html = shown(browser);
      const contradiction =
        origin === 'current' &&
        ['other iteration', 'other master', 'other version', 'empty'].includes(result);
      expect(
        html.includes('could not confirm the link from Where used'),
        origin + ' → ' + result,
      ).toBe(contradiction);
      expect(html.includes('No direct BOM components visible')).toBe(
        result === 'empty' && !contradiction,
      );
      expect(html.includes('Vault returned direct Item links only')).toBe(result === 'direct');
      const before = requests.length;
      await browser.back();
      expect(requests.slice(before)).toEqual([
        {
          action: 'item_detail',
          session,
          id: pin.id,
          section: 'parents',
          view: origin === 'saved' ? 'saved' : 'current',
        },
      ]);
      expect(browser.get().inspection?.detail?.view).toBe(origin);
    }
  }
});

it('distinguishes version-specific Vault file evidence from an empty or inaccessible Item BOM', async () => {
  const coverages = ['partial', 'complete', 'withheld', 'unavailable'] as const;
  for (const version of [1, 17, 250]) {
    for (const coverage of coverages) {
      const file = {
        id: '5',
        master: '6',
        name: 'Pin.ipt',
        folder: '$',
        folderId: '1',
        size: 0,
        version,
        checkedOut: false,
      };
      const browser = new VaultBrowserSession(async (p) => {
        if (p.action === 'connect') return { ...login, files: [file] };
        if (p.action === 'versions') return { ...ready, files: [file] };
        return {
          ...ready,
          detail: {
            subject: { kind: 'file', id: file.id, master: file.master, name: file.name, version },
            section: 'items',
            properties: [],
            links: [],
            coverage,
          },
        };
      });
      await browser.connect();
      await browser.select(file);
      await browser.section('items');
      const html = shown(browser);
      expect(html.includes('Partial results for file version ' + version)).toBe(
        coverage === 'partial',
      );
      expect(html.includes('No linked items visible')).toBe(coverage === 'complete');
      expect(html).not.toContain('No direct BOM components');
      const { browser: items } = await openItem(() => ({ coverage }));
      await items.section('uses');
      const bom = shown(items);
      expect(bom.includes('For CAD references')).toBe(coverage === 'complete');
      expect(bom.includes('No direct BOM components')).toBe(coverage === 'complete');
      expect(bom).not.toContain('Partial results for file version');
    }
  }
});

it('ignores delayed Vault scroll and filter events from replaced views of the same Item', async () => {
  for (const route of ['reopen', 'back', 'resume']) {
    for (const stale of [{ top: 0 }, { filter: '' }, { top: 22, filter: 'obsolete' }]) {
      const { browser } = await openItem((p) =>
        p.id === pin.id && p.section === 'uses'
          ? { links: [{ subject: mount, relation: 'BOM component' }] }
          : {},
      );
      await browser.section('uses');
      const previous = browser.get().inspection!;
      if (route === 'reopen') {
        browser.closeDetail();
        await browser.select(browser.get().items[0]);
        await browser.section('uses');
      } else if (route === 'back') {
        await browser.follow(previous.detail!.links[0]);
        await browser.back();
      } else {
        browser.hide();
        await browser.resume();
      }
      const current = browser.get().inspection!.target;
      expect(current).toEqual(previous.target);
      const saved = { top: 54, filter: 'Mount' };
      browser.rememberPosition(current, saved);
      browser.rememberPosition(previous.target, stale);
      browser.hide();
      await browser.resume();
      expect(browser.get().inspection?.restored, route).toEqual(saved);
    }
  }
});

it('keeps the source rows hidden until fresh Vault pages confirm the same selection and view', async () => {
  for (const listSize of [1, 2, 4]) {
    for (const depth of [1, 2, 4]) {
      for (const change of ['same', 'missing', 'earlier', 'revoked', 'withheld']) {
        let returning = false;
        let lists = 0,
          pages = 0;
        const requests: Packet[] = [];
        const browser = new VaultBrowserSession(async (p) => {
          const name = returning ? 'Fresh' : 'Former';
          requests.push(p);
          if (p.action === 'connect') return login;
          if (p.action === 'check')
            return returning && change === 'revoked' ? { status: 'restricted' } : ready;
          if (p.action === 'folder') return { ...folder, path: [{ id: '1', name }] };
          if (p.action === 'item_search' || p.action === 'more') {
            lists++;
            const visible = lists === 1 && (!returning || change !== 'missing');
            return {
              ...ready,
              items: visible ? [{ ...pin, name }] : [],
              more: lists < listSize ? String(lists + (returning ? 4 : 0)).repeat(32) : undefined,
            };
          }
          if (p.action !== 'item_detail') return { status: 'closed' };
          const detail: VaultDetail = {
            subject: { ...pin, name },
            section: 'properties',
            coverage: 'complete',
            properties: [],
            links: [],
          };
          if (p.section === 'properties') return { ...ready, detail };
          pages++;
          const link: VaultLink = {
            subject: mount,
            relation: 'BOM component',
            position: name + pages,
          };
          const denied = returning && change === 'withheld';
          return {
            ...ready,
            detail: {
              ...detail,
              section: 'uses',
              view: returning && change === 'earlier' ? 'earlier' : 'current',
              coverage: denied ? 'withheld' : 'complete',
              links: denied ? [] : [link],
              more:
                !denied && pages < depth
                  ? String(pages + (returning ? 4 : 0)).repeat(32)
                  : undefined,
            },
          };
        });
        await browser.connect();
        await browser.switchMode('items');
        await browser.search('mount', true);
        for (let n = 1; n < listSize; n++) await browser.more();
        await browser.select(browser.get().items[0]);
        await browser.section('uses');
        for (let n = 1; n < depth; n++) await browser.moreDetails();
        const target = browser.get().inspection!.target;
        const position = { top: 54, filter: 'mount' };
        const mark = requests.length;
        browser.rememberPosition(target, position);
        browser.hide();
        browser.rememberPosition(target, { top: 0, filter: '' });
        expect(requests).toHaveLength(mark);
        returning = true;
        lists = pages = 0;
        const exposed: ReturnType<typeof browser.get>[] = [];
        browser.subscribe(() => {
          if (!browser.get().masked) exposed.push(browser.get());
        });
        await browser.resume();
        const state = browser.get();
        expect(exposed).toEqual([state]);
        expect(JSON.stringify(state)).not.toContain('Former');
        expect(requests[mark]).toEqual({ action: 'check', session });
        if (change === 'revoked') {
          expect(state.status).toBe('restricted');
          expect(lists + pages).toBe(0);
          continue;
        }
        expect(lists).toBe(Math.min(2, listSize));
        expect(state.path[0].name).toBe('Fresh');
        if (change === 'missing') {
          expect(state.selected).toBeUndefined();
          expect(state.inspection).toBeUndefined();
          expect(pages).toBe(0);
          continue;
        }
        expect(state.selected?.name).toBe('Fresh');
        expect(pages).toBe(change === 'withheld' ? 1 : Math.min(2, depth));
        expect(state.inspection?.restored).toEqual(change === 'same' ? position : undefined);
        const paged = requests.slice(mark).filter((p) => p.cursor);
        expect(paged.every((p) => p.cursor === '5'.repeat(32))).toBe(true);
        if (depth > 2 && change === 'same') {
          await browser.moreDetails();
          expect(requests.at(-1)).toMatchObject({ action: 'item_detail', cursor: '6'.repeat(32) });
        }
      }
    }
  }
});
