import { afterEach, expect, it, vi } from 'vitest';
import type { MenuLayout, MenuMode } from './menuDefault';
import {
  confirmMenuSave,
  readNavigationChoice,
  saveNavigationChoice,
} from './navigationPreference';

const employees = [
  '11111111-1111-4111-8111-111111111111/S-1-5-21-1-2-3-4',
  '11111111-1111-4111-8111-111111111111/S-1-5-21-1-2-3-5',
  '22222222-2222-4222-8222-222222222222/S-1-5-21-1-2-3-4',
];
const modes: MenuMode[] = ['service', 'practice', 'preview'];
const layouts: MenuLayout[] = ['side', 'compact', 'top'];
const legacy = 'companion.navigation.v1';

it('confirms personal menu changes only for newer receipts from the same service and employee', () => {
  const contexts = employees.map((profile) => {
    const [instance_id, actor_sid] = profile.split('/');
    return { instance_id, actor_sid };
  });
  // The menu identity is shared across users, so gaps are valid. This list is
  // ordered independently of JavaScript numeric precision, including 2^53 + 1.
  const serials = [
    null,
    '1',
    '2',
    '27',
    '9007199254740992',
    '9007199254740993',
    '9223372036854775807',
  ];
  const invalid = ['0', '01', '-1', ' 9', '1.5', '9223372036854775808', 5, ['8'], {}, undefined];
  for (const [index, expected_revision] of serials.entries()) {
    const body = { expected_revision, expected_context: contexts[0], layout: null };
    for (const context of contexts)
      for (const contract of ['companion-v1', 'unknown'])
        for (const revision of [...serials, ...invalid]) {
          const accepted =
            contract === 'companion-v1' &&
            context === contexts[0] &&
            serials.slice(index + 1).some((next) => next === revision);
          expect(confirmMenuSave(body, { contract, context: { ...context }, revision })).toBe(
            accepted,
          );
        }
  }
});

function workstation() {
  const saved = new Map<string, string>();
  const storage = {
    readOnly: false,
    getItem(key: string) {
      return saved.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (storage.readOnly) throw new Error('Storage is full');
      saved.set(key, value);
    },
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('navigator', {
    locks: { request: async (_name: string, _options: unknown, grant: () => void) => grant() },
  });
  return { saved, storage };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('keeps a readable employee layout when the legacy claim cannot be written', async () => {
  const { saved, storage } = workstation();
  storage.setItem(legacy, 'compact');
  saveNavigationChoice(employees[0], 'service', 'top');
  const before = new Map(saved);
  storage.readOnly = true;
  const loaded = await readNavigationChoice(employees[0], 'service', new AbortController().signal);
  expect(loaded.layout).toBe('top');
  expect(saved).toEqual(before);
});

it('isolates menu choices through every two-profile switch and a failed save on one workstation', async () => {
  const slots = employees.flatMap((profile) => modes.map((mode) => ({ profile, mode })));
  const signal = new AbortController().signal;
  const { saved, storage } = workstation();
  for (const first of slots)
    for (const second of slots)
      for (const start of layouts)
        for (const end of layouts) {
          saved.clear();
          expect(saveNavigationChoice(first.profile, first.mode, start).temporary).toBe(false);
          const before = await readNavigationChoice(second.profile, second.mode, signal);
          expect(before.layout).toBe(first === second ? start : undefined);
          saveNavigationChoice(second.profile, second.mode, end);
          const durable = new Map(saved);
          storage.readOnly = true;
          const unsaved = saveNavigationChoice(second.profile, second.mode, start);
          expect(unsaved).toMatchObject({ layout: start, temporary: true });
          expect(saved).toEqual(durable);
          storage.readOnly = false;
          const firstAgain = await readNavigationChoice(first.profile, first.mode, signal);
          const secondAgain = await readNavigationChoice(second.profile, second.mode, signal);
          expect(firstAgain.layout).toBe(first === second ? end : start);
          expect(secondAgain.layout).toBe(end);
        }
});

it('grants an unowned menu to only the first live service sign-in under both lock orders', async () => {
  for (const previous of [...layouts, 'invalid'])
    for (const order of [
      [0, 1],
      [1, 0],
    ])
      for (const abortFirst of [false, true]) {
        const { saved } = workstation();
        saved.set(legacy, previous);
        const queue: (() => void)[] = [];
        vi.stubGlobal('navigator', {
          locks: {
            request: (_name: string, _options: unknown, grant: () => void) =>
              new Promise<void>((resolve) =>
                queue.push(() => {
                  grant();
                  resolve();
                }),
              ),
          },
        });
        const controllers = [new AbortController(), new AbortController()];
        const active = controllers[0].signal;
        for (const mode of modes) {
          expect((await readNavigationChoice(undefined, mode, active)).layout).toBeUndefined();
          if (mode !== 'service')
            expect((await readNavigationChoice(employees[0], mode, active)).layout).toBeUndefined();
        }
        expect(saved.size).toBe(1);
        const loads = controllers.map((controller, i) =>
          readNavigationChoice(employees[i], 'service', controller.signal),
        );
        expect(queue).toHaveLength(2);
        if (abortFirst) controllers[order[0]].abort();
        for (const index of order) queue[index]();
        const winner = order[abortFirst ? 1 : 0];
        const claimed = previous === 'top' || previous === 'compact' ? previous : undefined;
        const results = await Promise.all(loads);
        expect(results[winner].layout).toBe(claimed);
        expect(results[1 - winner].layout).toBeUndefined();
        expect(saved.get(legacy)).toBe(previous);
        saved.set(legacy, 'top');
        const next = await readNavigationChoice(
          employees[2],
          'service',
          new AbortController().signal,
        );
        expect(next.layout).toBeUndefined();
      }
});
