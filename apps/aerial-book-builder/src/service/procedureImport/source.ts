import type { UiKey } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import type { LeanPhoto } from '../generated/types.gen';
export type ReadWord = (file: File, signal: AbortSignal) => Promise<string[]>;
export type SourcePart = {
  number: number;
  text: string;
  photo?: Omit<LeanPhoto, 'alt'>;
  issue?: UiKey;
};
export type ImportRow = {
  parts: SourcePart[];
  title: string;
  suggestedTitle: string;
  instruction: string;
  warning: string;
  expected: string;
  includePhoto: boolean;
  caption: string;
  selected: boolean;
};
export type Source = {
  name: string;
  kind: 'docx' | 'txt' | 'pdf';
  rows: ImportRow[];
};

export const unitNames = { docx: 'Paragraph', txt: 'Line', pdf: 'Page' } as const;
function mapPart(part: SourcePart, kind: Source['kind']): ImportRow {
  const instruction = part.text
    .replace(/\r\n?|\u2028|\u2029/g, '\n')
    .replace(/\p{Zs}/gu, ' ')
    .trim();
  const first = instruction.split('\n', 1)[0].trim().replace(/\s+/gu, ' ');
  const title = first && first.length <= 96 ? first : unitNames[kind] + ' ' + part.number;
  return {
    parts: [part],
    title,
    suggestedTitle: title,
    includePhoto: !!part.photo && !instruction,
    caption: '',
    instruction,
    warning: '',
    expected: '',
    selected: true,
  };
}

async function readText(file: File) {
  const data = await file.arrayBuffer();
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    if (text.includes('\0')) throw Error();
    return text.split(/\r\n?|\n/);
  } catch {
    throw new UiFailure('Save a copy as UTF-8 plain text and choose it again.');
  }
}

const byteLimitMiB = { txt: 1, docx: 16, pdf: 32 };
export async function readSource(
  file: File,
  readWord: ReadWord,
  signal: AbortSignal,
  progress: (page: number, pages: number) => void = () => {},
): Promise<Source> {
  signal.throwIfAborted();
  const kind = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase();
  if (kind !== 'txt' && kind !== 'docx' && kind !== 'pdf')
    throw new UiFailure('Choose a PDF, DOCX or UTF-8 TXT file.');
  if (!file.size) throw new UiFailure('This file is empty. Choose a copy with content.');
  if (file.size > byteLimitMiB[kind] * 1024 * 1024)
    throw new UiFailure('Split this {kind} into files of up to {limit} MB each.', {
      kind: kind.toUpperCase(),
      limit: byteLimitMiB[kind],
    });
  if (kind === 'pdf') {
    const { readPdf } = await import('./pdf');
    const parts = await readPdf(file, signal, progress);
    signal.throwIfAborted();
    return { name: file.name, kind, rows: parts.map((part) => mapPart(part, kind)) };
  }
  const paragraphs = kind === 'docx' ? await readWord(file, signal) : await readText(file);
  signal.throwIfAborted();
  const rows: ImportRow[] = [];
  let length = 0;
  for (const [index, text] of paragraphs.entries()) {
    length += text.length;
    if (length > 300_000)
      throw new UiFailure('Split this document into files of up to 300,000 characters each.');
    if (!text.trim()) continue;
    if (rows.length >= 500)
      throw new UiFailure('Split this document into files of up to 500 paragraphs or lines each.');
    rows.push(mapPart({ number: index + 1, text }, kind));
  }
  if (!rows.length)
    throw new UiFailure(
      'No readable text. For scans and illustrations, save a PDF and choose it here.',
    );
  return { name: file.name, kind, rows };
}
