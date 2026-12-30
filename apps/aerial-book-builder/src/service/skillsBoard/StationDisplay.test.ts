import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import SkillsMatrix from '../SkillsMatrix';
import type { UserAccessResponse } from '../generated/types.gen';
import type { InventorySession } from '../inventorySession';
import { UserAccessContext } from '../userAccess';
import { LeanCommands } from '../leanCommands';
import { StationDisplay } from './StationDisplay';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));

it('offers the station display only from an active supervisor matrix', () => {
  function matrix(supervise: boolean, active = true) {
    const access: UserAccessResponse = {
      contract: 'companion-v1',
      context: {
        instance_id: '11111111-1111-4111-8111-111111111111',
        actor_sid: 'S-1-5-21-1-2-3-1001',
      },
      role: 'Operator',
      permissions: {
        assign_part_types: false,
        manage_part_types: false,
        manage_users: false,
        submit_suggestions: false,
      },
      systems: { enabled: ['skills'], supervised: supervise ? ['skills'] : [], revision: '1' },
    };
    const session = {
      getSource: () => access,
      getSnapshot: () => ({ access }),
      subscribe: () => () => {},
    } as unknown as InventorySession;
    return renderToStaticMarkup(
      createElement(
        UserAccessContext.Provider,
        { value: access },
        createElement(SkillsMatrix, { active, session }),
      ),
    );
  }
  expect(matrix(true)).toContain('Station display');
  expect(matrix(true)).toContain('Set target');
  expect(matrix(true, false)).toBe('');
  expect(matrix(false)).not.toContain('Station display');
  expect(matrix(false)).toContain('My training');
});

it('leaves a shared screen locked after supervision or the authorized draft scope changes', () => {
  for (const supervise of [false, true]) {
    const html = renderToStaticMarkup(
      createElement(StationDisplay, {
        owner: {
          commands: new LeanCommands(),
          context: {
            instance_id: '11111111-1111-4111-8111-111111111111',
            actor_sid: 'S-1-5-21-1-2-3-1001',
          },
          supervise,
          purchasing: false,
          procedures: false,
          valid: () => true,
          lost: vi.fn(),
        },
        filters: supervise ? null : { station: 'Old station' },
        appearance: null,
        apply: vi.fn(),
        close: vi.fn(),
      }),
    );
    expect(html).toContain('Station display cleared');
    expect(html).toContain('Return to Skills');
    expect(html).not.toMatch(/My training|Old station|Station &amp; shift/);
  }
});
