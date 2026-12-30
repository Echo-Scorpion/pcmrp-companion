import type { Page } from '@playwright/test';
import { systemIds, type SystemId } from '../../src/service/companySystems';

// Synthetic employee only. The client still has to request its scoped /users/access reply.
export async function pilotFor(page: Page, systems: readonly SystemId[] = systemIds) {
  await page.addInitScript(
    (enabled) => {
      const employee = 'S-1-5-21-1-2-3-1001';
      window.__pilotSettings = {
        revision: '1',
        settings: enabled.map((system) => ({
          system,
          mode: 'pilot' as const,
          revision: '1',
          members: [employee],
          supervisors: [employee],
          changed_at: '2026-12-02T13:00:00Z',
          changed_by: employee,
        })),
      };
    },
    [...systems],
  );
}
