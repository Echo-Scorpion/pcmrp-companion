import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryStorage } from '../pilot/testFixtures';
import {
  calculateServiceReportTable,
  prepareServiceWorkOrders,
  queryInventory,
  readLibraryStatus,
  searchServiceAssemblies,
} from './client';
import { ServiceIndividualSession } from './individualSession';
import { ServiceReportSession } from './reportSession';
import { readIndividualJob } from './individualProtocol';
import { readReportJob } from './reportProtocol';
import {
  assemblyPage,
  bomJob,
  generatedIndividual,
  preparedIndividual,
} from './individualTestFixtures';
import { context, generated, inventoryBasis, success, tableJob } from './reportTestFixtures';

vi.mock('./client', () => ({
  calculateServiceReportTable: vi.fn(),
  prepareServiceWorkOrders: vi.fn(),
  queryInventory: vi.fn(),
  readLibraryStatus: vi.fn(),
  readWorkOrderComponents: vi.fn(),
  searchServiceAssemblies: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.mocked(queryInventory).mockResolvedValue(success(inventoryBasis()));
  vi.mocked(readLibraryStatus).mockResolvedValue(
    success({
      contract: 'companion-v1',
      context,
      configured: false,
      resource_id: null,
      generation_id: null,
      observed_at: null,
    }),
  );
  vi.mocked(searchServiceAssemblies).mockResolvedValue(success(assemblyPage()));
});
afterEach(() => {
  vi.useRealTimers();
});

it('acknowledges only a complete typed refusal and preserves every other Report or Work Order request across restart', async () => {
  for (const flow of ['report', 'work-order']) {
    for (const reason of ['changed_command', 'stale_basis', 'preparation_unavailable']) {
      const refusal = { contract: 'companion-v1', context, reason };
      for (const [body, definite] of [
        [refusal, true],
        [{ ...refusal, reason: [reason] }, false],
        [{ ...refusal, reason: [[reason]] }, false],
        [{ ...refusal, reason: 'OTHER' }, false],
        [{ ...refusal, details: 'incomplete' }, false],
        [{ ...refusal, contract: 'unknown' }, false],
        [{ contract: 'companion-v1', reason }, false],
        [{ ...refusal, context: null }, false],
        [{ ...refusal, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1010' } }, false],
      ] as const) {
        const storage = new MemoryStorage();
        const reply = {
          data: undefined,
          request: new Request('https://fixture.invalid'),
          response: new Response('', { status: 409 }),
          error: body,
        };
        const open = () =>
          flow === 'report'
            ? new ServiceReportSession(context.instance_id, storage)
            : new ServiceIndividualSession(context.instance_id, storage);
        vi.mocked(calculateServiceReportTable).mockResolvedValueOnce(reply as never);
        vi.mocked(prepareServiceWorkOrders).mockResolvedValueOnce(reply as never);
        const session = open();
        const stop = session.start();
        if (session instanceof ServiceReportSession) {
          await session.refreshBasis();
          expect(await session.calculate({ sales_order: ['SO1'] })).toBe(false);
        } else {
          await session.refreshCatalog();
          expect(session.add('UTLN-TEST', 3)).toBe(true);
          expect(await session.prepare()).toBe(false);
        }
        const saved = [...storage.values.entries()]
          .filter(([key]) => key.includes('-command:'))
          .map(([, value]) => JSON.parse(value));
        expect(saved, JSON.stringify([flow, body])).toHaveLength(definite ? 0 : 1);
        const lostIdentity = 'context' in body && body.context !== context;
        expect(session.getSnapshot().blocked).toBe(lostIdentity);
        expect(session.getSnapshot().pending).toEqual(lostIdentity ? [] : saved);
        stop();
        const restarted = open();
        const close = restarted.start();
        if (restarted instanceof ServiceReportSession) await restarted.refreshBasis();
        else await restarted.refreshCatalog();
        expect(restarted.getSnapshot().pending).toEqual(saved);
        expect(restarted.getSnapshot().references).toEqual([]);
        expect(calculateServiceReportTable).toHaveBeenCalledTimes(flow === 'report' ? 1 : 0);
        expect(prepareServiceWorkOrders).toHaveBeenCalledTimes(flow === 'work-order' ? 1 : 0);
        close();
        vi.mocked(calculateServiceReportTable).mockReset();
        vi.mocked(prepareServiceWorkOrders).mockReset();
      }
    }
  }
});

it('rejects non-string status and operation tags even when they coerce to valid names', () => {
  for (const [job, read] of [
    [tableJob(), readReportJob],
    [generated(), readReportJob],
    [bomJob(), readIndividualJob],
    [preparedIndividual(), readIndividualJob],
    [generatedIndividual(), readIndividualJob],
  ] as const) {
    for (const state of ['queued', 'running', 'cancelled']) {
      const incomplete = {
        ...job,
        state,
        pdf: null,
        reviewed: null,
        ...('bom' in job ? { bom: null } : { table: null }),
      };
      expect(read(incomplete, context)).toEqual(incomplete);
      for (const key of ['state', 'operation'] as const) {
        for (const invalid of [[incomplete[key]], [[incomplete[key]]], null, false]) {
          expect(() => read({ ...incomplete, [key]: invalid }, context)).toThrow();
        }
      }
    }
  }
});
