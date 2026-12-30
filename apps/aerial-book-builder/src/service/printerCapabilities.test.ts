import { describe, expect, it } from 'vitest';
import { checkOutput, readCapabilities, type PrinterCapabilities } from './printerCapabilities';

const printerName = 'Synthetic queue';
const request = {
  printerName,
  copies: 3,
  paper: 'Letter' as const,
  staple: 'StapleTopLeft' as const,
};
const caps: PrinterCapabilities = {
  name: printerName,
  available: true,
  max_copies: 3,
  papers: ['Letter', 'A4'],
  staple: true,
};

describe('printer capability checks', () => {
  it('rejects another queue, malformed answers and unsupported protocol fields', () => {
    expect(readCapabilities(caps, printerName)).toEqual(caps);
    for (const value of [
      null,
      { ...caps, name: 'Other' },
      { ...caps, staple: 1 },
      { ...caps, available: 'yes' },
      { ...caps, max_copies: 0 },
      { ...caps, papers: ['Unsupported'] },
      { ...caps, papers: ['Letter', 'Letter'] },
      { ...caps, port: 'private' },
    ])
      expect(() => readCapabilities(value, printerName)).toThrow();
  });
  it('never confirms a known mismatch and separates unavailable from unknown', () => {
    const bad = checkOutput(request, { ...caps, max_copies: 1, staple: false, papers: ['A4'] });
    expect(bad.kind).toBe('blocked');
    expect(bad.text).toContain('Letter');
    expect(bad.text).toContain('stapling');
    expect(bad.text).toContain('1 copy');
    expect(checkOutput(request, { ...caps, available: false }).kind).toBe('blocked');
    expect(checkOutput(request, undefined).kind).toBe('checking');
    expect(checkOutput(request, null).kind).toBe('unknown');
    expect(
      checkOutput(request, { ...caps, max_copies: null, staple: null, papers: null }).kind,
    ).toBe('unknown');
    expect(checkOutput(request, { ...caps, max_copies: null, staple: false }).kind).toBe('blocked');
    expect(checkOutput(request, caps).kind).toBe('ready');
  });
  it('checks only requested features and allows choosing the printer later', () => {
    const basic = { printerName, copies: 1 };
    expect(
      checkOutput(basic, { ...caps, max_copies: null, staple: false, papers: null }).kind,
    ).toBe('ready');
    expect(checkOutput({ ...request, printerName: '' }, undefined).kind).toBe('deferred');
    expect(checkOutput({ ...basic, copies: 4 }, caps).kind).toBe('blocked');
    expect(checkOutput({ ...basic, staple: 'StapleDualTop' }, { ...caps, staple: null }).kind).toBe(
      'unknown',
    );
  });
});
