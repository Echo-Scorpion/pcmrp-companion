import { strFromU8, unzipSync } from 'fflate';
import { parseTable } from '../bomChangePreview';
import { sheetMime } from './formats';

type Table = { rows: string[][]; limited: boolean };
export type Sample =
  | { sheets: string[]; read: (index: number) => Table }
  | { text: string; limited: boolean };
const maxRows = 200;
const maxColumns = 40;
const maxText = 200_000;

export function columnName(index: number): string {
  return (
    (index >= 26 ? columnName(Math.floor(index / 26) - 1) : '') +
    String.fromCharCode(65 + (index % 26))
  );
}
export function cellColumn(address: string) {
  const match = /^([A-Z]{1,3})\d+$/.exec(address);
  if (!match) return -1;
  let index = 0;
  for (const letter of match[1]) index = index * 26 + letter.charCodeAt(0) - 64;
  return index <= maxColumns ? index - 1 : -1;
}

export function delimited(text: string) {
  const over = text.length > maxText;
  const data = parseTable(over ? text.slice(0, text.lastIndexOf('\n', maxText)) : text);
  return {
    rows: data.slice(0, maxRows).map((row) => row.slice(0, maxColumns)),
    limited: over || data.length > maxRows || data.some((row) => row.length > maxColumns),
  };
}

function xml(data: Uint8Array) {
  const parsed = new DOMParser().parseFromString(strFromU8(data), 'application/xml');
  if (parsed.doctype || parsed.querySelector('parsererror')) throw new Error();
  return parsed.documentElement;
}
const all = (node: Element, key: string) => node.getElementsByTagNameNS('*', key);
function textOf(node: Element) {
  return Array.from(all(node, 't'), (entry) => entry.textContent ?? '').join('');
}

function cells(source: Uint8Array, shared: string[]): Table {
  const sheet = xml(source);
  const rows: string[][] = [];
  let limited = false;
  const records = all(sheet, 'row');
  for (let i = 0; i < records.length; i++) {
    const node = records[i];
    const rowNumber = Number(node.getAttribute('r') ?? i + 1);
    if (!Number.isSafeInteger(rowNumber) || rowNumber < 1 || rowNumber > maxRows) {
      limited = true;
      break;
    }
    while (rows.length < rowNumber) rows.push([]);
    const row = rows[rowNumber - 1];
    for (const cell of all(node, 'c')) {
      const address = cell.getAttribute('r');
      const column = address ? cellColumn(address) : row.length;
      if (column < 0 || column >= maxColumns) {
        limited = true;
        continue;
      }
      const value = all(cell, 'v')[0]?.textContent;
      const type = cell.getAttribute('t');
      // Never run formulas, follow hyperlinks or mount workbook markup in the page.
      const display =
        type === 'inlineStr'
          ? textOf(cell)
          : value == null
            ? all(cell, 'f').length
              ? '[No saved result]'
              : ''
            : type === 's'
              ? (shared[Number(value)] ?? '')
              : type === 'b'
                ? value === '1'
                  ? 'TRUE'
                  : 'FALSE'
                : value;
      if (display.length > 600) limited = true;
      row[column] = display.length > 600 ? display.slice(0, 600) + '…' : display;
    }
  }
  return { rows, limited };
}

function workbook(bytes: Uint8Array): Sample {
  let budget = 64 * 1024 * 1024;
  const parts = unzipSync(bytes, {
    filter: ({ name, originalSize }) => {
      if (
        !/^xl\/(workbook.xml|_rels\/workbook.xml.rels|sharedStrings.xml|worksheets\/[^/]+\.xml)$/.test(
          name,
        )
      )
        return false;
      budget -= originalSize;
      if (budget < 0 || originalSize > 24 * 1024 * 1024) throw new Error();
      return true;
    },
  });
  const relationships = xml(parts['xl/_rels/workbook.xml.rels']);
  const book = xml(parts['xl/workbook.xml']);
  const links = new Map(
    Array.from(all(relationships, 'Relationship'), (node) => [
      node.getAttribute('Id'),
      node.getAttribute('Target') ?? '',
    ]),
  );
  const dictionary = parts['xl/sharedStrings.xml'];
  const shared = dictionary ? Array.from(all(xml(dictionary), 'si'), textOf) : [];
  const nodes = Array.from(all(book, 'sheet'));
  if (!nodes.length) throw new Error();
  const sheets = nodes.map((node, i) => node.getAttribute('name') || 'Sheet ' + (i + 1));
  return {
    sheets,
    read(index: number) {
      const key = nodes[index].getAttributeNS(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'id',
      );
      const path = links.get(key)?.replace(/^\/?xl\//, '');
      if (!path || !parts['xl/' + path]) throw new Error();
      return cells(parts['xl/' + path], shared);
    },
  };
}

export function sample(encoded: string, type: string): Sample {
  const binary = atob(encoded);
  const bytes = new Uint8Array(
    type === sheetMime ? binary.length : Math.min(binary.length, 4 * maxText + 4),
  );
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  if (type === sheetMime) return workbook(bytes);
  const text = new TextDecoder().decode(bytes);
  if (type === 'text/csv' || type === 'text/tab-separated-values') {
    try {
      const table = delimited(text);
      return { sheets: [type === 'text/csv' ? 'CSV' : 'TSV'], read: () => table };
    } catch {
      /* A quoted row can extend beyond the sample. Show the source text. */
    }
  }
  return { text: text.slice(0, maxText), limited: text.length > maxText };
}
