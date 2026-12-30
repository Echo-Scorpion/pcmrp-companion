import { record } from '../lib/remoteProtocol';
import { staples, type PrintRequest } from './reportPrintProtocol';

export const paperChoices = ['Letter', 'Legal', 'Tabloid', 'A4'] as const;
export type Paper = (typeof paperChoices)[number];
export type Staple = Exclude<PrintRequest['staple'], 'None'>;
export type PrinterCapabilities = {
  name: string;
  available: boolean;
  papers: Paper[] | null;
  max_copies: number | null;
  staple: boolean | null;
};
export type OutputRequest = {
  printerName: string;
  copies: number;
  paper?: Paper;
  staple?: Staple;
};
export type OutputCheck = {
  kind: 'checking' | 'deferred' | 'blocked' | 'unknown' | 'ready';
  text: string;
};

export const isPaper = (value: unknown): value is Paper =>
  typeof value === 'string' && paperChoices.some((paper) => paper === value);

export function validStaple(value: unknown, book: boolean): value is Staple {
  return book
    ? value === 'StapleTopLeft'
    : value !== 'None' && staples.some((entry) => entry === value);
}

export function readCapabilities(value: unknown, printer: string): PrinterCapabilities {
  if (
    !record(value) ||
    Object.keys(value).sort().join() !== 'available,max_copies,name,papers,staple' ||
    !printer ||
    value.name !== printer ||
    typeof value.available !== 'boolean' ||
    !(value.staple === null || typeof value.staple === 'boolean') ||
    !(
      value.max_copies === null ||
      (typeof value.max_copies === 'number' &&
        Number.isSafeInteger(value.max_copies) &&
        value.max_copies > 0)
    ) ||
    !(
      value.papers === null ||
      (Array.isArray(value.papers) &&
        value.papers.length <= paperChoices.length &&
        value.papers.every(isPaper) &&
        new Set(value.papers).size === value.papers.length)
    )
  )
    throw new Error('Printer capabilities unavailable.');
  return value as PrinterCapabilities;
}

export function checkOutput(
  request: OutputRequest,
  result: PrinterCapabilities | null | undefined,
): OutputCheck {
  if (!request.printerName)
    return { kind: 'deferred', text: 'Choose and check the printer at print time.' };
  if (result === undefined) return { kind: 'checking', text: 'Checking printer capabilities…' };
  if (!result || result.name !== request.printerName)
    return { kind: 'unknown', text: 'Windows could not confirm the printer capabilities.' };
  if (!result.available)
    return {
      kind: 'blocked',
      text: 'This queue is unavailable. Choose another printer or choose when printing.',
    };
  const blocked: string[] = [];
  const unknown: string[] = [];
  if (request.paper) {
    if (!result.papers?.length) unknown.push(request.paper + ' paper');
    else if (!result.papers.includes(request.paper)) blocked.push(request.paper + ' paper');
  }
  if (request.staple) {
    if (result.staple === null) unknown.push('stapling');
    else if (!result.staple) blocked.push('stapling');
  }
  if (request.copies > 1) {
    if (result.max_copies === null) unknown.push('multiple copies');
    else if (request.copies > result.max_copies)
      blocked.push(
        'requested copies (limit ' +
          result.max_copies +
          (result.max_copies === 1 ? ' copy)' : ' copies)'),
      );
  }
  if (blocked.length)
    return {
      kind: 'blocked',
      text:
        'Unavailable on this queue · ' +
        blocked.join(', ') +
        '. Change the output or choose another printer.',
    };
  if (unknown.length)
    return { kind: 'unknown', text: 'Windows cannot confirm ' + unknown.join(', ') + '.' };
  if (result.max_copies === null && result.papers === null && result.staple === null)
    return {
      kind: 'unknown',
      text: 'The queue is listed but the driver provided no capabilities.',
    };
  return {
    kind: 'ready',
    text: request.staple
      ? 'Stapling reported. Confirm the position on the printer.'
      : 'Queue supports the checked options.',
  };
}
