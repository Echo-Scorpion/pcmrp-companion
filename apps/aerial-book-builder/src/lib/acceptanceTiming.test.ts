import { expect, it } from 'vitest';
import { ipcWallTiming } from './acceptanceTiming';

const observed = {
  browserSentAt: 1000,
  browserReceivedAt: 1200,
  nativeEnteredAt: 1005,
  nativeFinishedAt: 1105,
  ipcMs: 200,
  nativeCallMs: 100,
};

it('distinguishes inbound and outbound delay without changing monotonic elapsed time', () => {
  expect(ipcWallTiming(observed)).toEqual({
    browserSentAt: 1000,
    nativeEnteredAt: 1005,
    nativeFinishedAt: 1105,
    browserReceivedAt: 1200,
    consistent: true,
    inboundMs: 5,
    outboundMs: 95,
  });
});

it('retains small signed clock-rounding differences without clamping', () => {
  expect(
    ipcWallTiming({
      ...observed,
      browserReceivedAt: 1100,
      nativeEnteredAt: 999.5,
      nativeFinishedAt: 1100.5,
      ipcMs: 100,
      nativeCallMs: 101,
    }),
  ).toMatchObject({ consistent: true, inboundMs: -0.5, outboundMs: -0.5 });
});

it.each([
  ['browser clock jumps', { browserReceivedAt: 1300 }],
  ['native clock jumps', { nativeFinishedAt: 1155 }],
  ['native starts early', { nativeEnteredAt: 980, nativeFinishedAt: 1080 }],
  ['native ends late', { nativeEnteredAt: 1110, nativeFinishedAt: 1210 }],
  ['browser clock reverses', { browserReceivedAt: 900 }],
  ['native clock reverses', { nativeEnteredAt: 1105, nativeFinishedAt: 1005 }],
] as const)('retains the readings when %s', (_, change) => {
  const anchors = { ...observed, ...change };
  const result = ipcWallTiming(anchors);
  expect(result).toMatchObject({ consistent: false, inboundMs: null, outboundMs: null });
  expect(result?.nativeEnteredAt).toBe(anchors.nativeEnteredAt);
  expect(result?.nativeFinishedAt).toBe(anchors.nativeFinishedAt);
});

for (const duration of ['nativeCallMs', 'ipcMs'] as const) {
  it(`preserves the raw readings when ${duration} cannot be used`, () => {
    const values: Array<number | null> = [NaN, Infinity, -Infinity, -1];
    if (duration === 'nativeCallMs') values.push(null);
    for (const value of values) {
      const result = ipcWallTiming({ ...observed, [duration]: value });
      expect(result, String(value)).toEqual({
        browserSentAt: 1000,
        nativeEnteredAt: 1005,
        nativeFinishedAt: 1105,
        browserReceivedAt: 1200,
        consistent: false,
        inboundMs: null,
        outboundMs: null,
      });
    }
  });
}

it.each([undefined, null, -1, NaN, Infinity, '1005'])(
  'does not fabricate missing or invalid native anchors (%s)',
  (anchor) => {
    expect(ipcWallTiming({ ...observed, nativeEnteredAt: anchor })).toBeNull();
    expect(ipcWallTiming({ ...observed, nativeFinishedAt: anchor })).toBeNull();
  },
);

it('retains the original clock readings for every boundary of the timing tolerance', () => {
  // Independent input construction. Both elapsed intervals remain positive.
  const offsets = [-3, -2, -0.5, 0, 2, 5];
  const errors = [-6, -5, 0, 5, 6];
  let valid = 0;
  let invalid = 0;
  for (const inbound of offsets) {
    for (const outbound of offsets) {
      const nativeEnteredAt = 1000 + inbound;
      const nativeFinishedAt = nativeEnteredAt + 100;
      const browserReceivedAt = nativeFinishedAt + outbound;
      const anchors = { browserSentAt: 1000, nativeEnteredAt, nativeFinishedAt, browserReceivedAt };
      for (const browserError of errors) {
        for (const nativeError of errors) {
          const result = ipcWallTiming({
            ...anchors,
            ipcMs: 100 + inbound + outbound + browserError,
            nativeCallMs: 100 + nativeError,
          });
          // Only the first offset and the two extreme errors are outside the contract.
          const consistent =
            inbound !== -3 &&
            outbound !== -3 &&
            ![-6, 6].includes(browserError) &&
            ![-6, 6].includes(nativeError);
          expect(result, [inbound, outbound, browserError, nativeError].join(', ')).toEqual({
            ...anchors,
            consistent,
            inboundMs: consistent ? inbound : null,
            outboundMs: consistent ? outbound : null,
          });
          if (result?.consistent) valid++;
          else invalid++;
        }
      }
    }
  }
  expect([valid, invalid]).toEqual([225, 675]);
});
