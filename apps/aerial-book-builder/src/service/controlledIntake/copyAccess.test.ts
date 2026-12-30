import { expect, it, vi } from 'vitest';
import type { UserAccessResponse } from '../generated/types.gen';
import { copyAccess } from './copyAccess';

const context = { instance_id: 'training', actor_sid: 'supervisor' };
const supervisor: UserAccessResponse = {
  context,
  role: 'Operator',
  contract: 'companion-v1',
  systems: { enabled: ['documents'], supervised: ['documents'], revision: '1' },
  permissions: {
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
  },
};

it('requires the same live Documents supervisor at handoff even when the main page is still visible', async () => {
  const source = { context, role: supervisor.role, generation_id: 'first' };
  const state = { access: supervisor as UserAccessResponse | null, online: true, blocked: false };
  const session = {
    getSource: () => ({ ...source }),
    getSnapshot: () => state,
    getActorSid: () => context.actor_sid,
    refreshAccess: vi.fn(async () => {}),
  };
  const check = copyAccess(session);
  expect(await check(false)).toBe(true);
  session.refreshAccess.mockImplementationOnce(async () => {
    state.access = { ...supervisor, systems: { ...supervisor.systems!, supervised: [] } };
  });
  expect(await check(true)).toBe(false);
  expect(session.refreshAccess).toHaveBeenCalledTimes(1);
  state.access = { ...supervisor, systems: { ...supervisor.systems!, enabled: [] } };
  expect(await check(false)).toBe(false);
  state.access = { ...supervisor, context: { ...context, actor_sid: 'other' } };
  expect(await check(false)).toBe(false);
  state.access = null;
  expect(await check(false)).toBe(false);
  state.access = supervisor;
  state.blocked = true;
  expect(await check(false)).toBe(false);
  state.blocked = false;
  source.role = 'Administrator';
  state.access = { ...supervisor, role: 'Administrator' };
  expect(await check(false)).toBe(false);
  source.role = 'Operator';
  state.access = supervisor;
  source.generation_id = 'second';
  expect(await check(false)).toBe(false);
});
