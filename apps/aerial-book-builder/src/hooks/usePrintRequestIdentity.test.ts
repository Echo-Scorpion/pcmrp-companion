import { beforeEach, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('react', () => ({
  useRef: (current: unknown) => {
    if (!harness.value) harness.value = { current };
    return harness.value;
  },
  useCallback: (fn: unknown) => fn,
}));
import { usePrintRequestIdentity } from './usePrintRequestIdentity';

beforeEach(() => {
  harness.value = undefined;
});

it('keeps an unresolved print bound to its reviewed packet until explicitly forgotten', () => {
  const requests = usePrintRequestIdentity();
  const request = { items: [{ part_number: 'FRAME', qty: 3 }], printer_name: 'SYNTHETIC' };
  const reviewed = { preparation_id: 'first', missing_drawings: [], warning_ids: [] };
  expect(requests.find(request)).toBeUndefined();
  const first = requests.get(request, reviewed);
  const changedSource = { preparation_id: 'later', missing_drawings: [], warning_ids: [] };
  expect(requests.get(request, changedSource).idempotencyKey).toBe(first.idempotencyKey);
  expect(requests.find(request)?.reviewed).toEqual(reviewed);
  expect(requests.find({ ...request, printer_name: 'ANOTHER' })).toBeUndefined();
  first.forget();
  expect(requests.find(request)).toBeUndefined();
  const next = requests.get(request, changedSource);
  expect(next.idempotencyKey).not.toBe(first.idempotencyKey);
  expect(next.reviewed).toEqual(changedSource);
});
