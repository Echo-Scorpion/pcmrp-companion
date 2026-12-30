import { expect, it, vi } from 'vitest';
import { getSupplierQuoteRequest, listSupplierQuoteRequests } from './client';
import { listQuotes, readQuote } from './supplierQuoteClient';

vi.mock('./client', () => ({
  listSupplierQuoteRequests: vi.fn(),
  getSupplierQuoteRequest: vi.fn(),
}));

it.each([400, 422, 403, 401, 409, 503])(
  'only retries the comparison read for an older worker refusing the field (%i)',
  async (status) => {
    const get = vi.mocked(getSupplierQuoteRequest).mockReset();
    const denied = (code: number) => ({
      data: undefined,
      error: { error: 'forbidden' as const },
      request: new Request('https://fixture.invalid/quotes/get'),
      response: new Response(null, { status: code }),
    });
    get.mockResolvedValueOnce(denied(status)).mockResolvedValueOnce(denied(403));
    const onAccessLost = vi.fn();
    const context = {
      instance_id: '11111111-1111-4111-8111-111111111111',
      actor_sid: 'S-1-5-21-1-2-3-1001',
    };
    await expect(
      readQuote({ context, onAccessLost }, '42', new AbortController().signal, true),
    ).rejects.toThrow();
    const fallback = status === 400 || status === 422;
    expect(get.mock.calls.map(([options]) => options.body)).toEqual([
      { request_id: '42', include_comparisons: true },
      ...(fallback ? [{ request_id: '42' }] : []),
    ]);
    expect(onAccessLost).toHaveBeenCalledTimes(fallback || [401, 403].includes(status) ? 1 : 0);
  },
);

it('withdraws access to displayed and printable quotes when the service revokes access', async () => {
  vi.mocked(listSupplierQuoteRequests).mockResolvedValue({
    data: undefined,
    error: { error: 'forbidden' },
    request: new Request('https://fixture.invalid/quotes/list'),
    response: new Response(null, { status: 403 }),
  });
  const onAccessLost = vi.fn();
  const context = {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  };
  await expect(
    listQuotes({ context, onAccessLost }, '', undefined, new AbortController().signal),
  ).rejects.toThrow('unavailable for this sign-in');
  expect(onAccessLost).toHaveBeenCalledOnce();
});
