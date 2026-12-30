import { strToU8, unzipSync, zipSync, type Unzipped } from 'fflate';
import { editRuns, legalLine } from './wordRuns';

const doc = 'word/document.xml';
const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const draw = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const xml = 'http://www.w3.org/XML/1998/namespace';
const m = 1024 * 1024;
const invalid =
  'We couldn’t open this Word file for editing. Use a plain DOCX without links or active content.';
const complex =
  'This document contains protected or tracked changes. Resolve them in Word before editing here.';
const extra =
  'This layout contains a feature the editor cannot show safely. Open the original in Word to change it.';

export class WordIssue extends Error {}
function requireWord<T>(condition: T, message = invalid): asserts condition {
  if (!condition) throw new WordIssue(message);
}
function xmlPart(data: Uint8Array | undefined) {
  requireWord(data?.length && data.length <= 8 * m);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  requireWord(!/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text));
  const parsed = new DOMParser().parseFromString(text, 'application/xml');
  requireWord(!parsed.doctype && !parsed.getElementsByTagName('parsererror').length);
  return parsed;
}

function readArchive(bytes: Uint8Array) {
  // Only called on a hash-checked service original or a completed, validated
  // private upload. Also bound the central directory before inflating any part.
  const names = new Set<string>();
  let budget = 24 * m;
  requireWord(bytes.length <= 8 * m && bytes.length > 22);
  const entries = unzipSync(bytes, {
    filter(entry) {
      const key = entry.name.toLowerCase();
      requireWord(
        names.size < 2048 &&
          !names.has(key) &&
          /^[a-zA-Z0-9_./[\] -]+\.(?:xml|rels|png|jpe?g)$/.test(entry.name) &&
          !entry.name.startsWith('/') &&
          !key.includes('..') &&
          !key.includes('//') &&
          !/activex|vbaproject|embeddings\/|macros\/|_xmlsignatures\//i.test(key) &&
          (entry.compression === 8 || entry.compression === 0) &&
          entry.originalSize > 0 &&
          entry.originalSize <= Math.min(8 * m, budget),
      );
      names.add(key);
      budget -= entry.originalSize;
      return true;
    },
  });
  requireWord(
    names.size === Object.keys(entries).length &&
      entries['_rels/.rels'] &&
      entries['[Content_Types].xml'],
  );
  return entries;
}

const descendants = (node: Element | Document, local: string, uri = ns) =>
  Array.from(node.getElementsByTagNameNS(uri, local));
const children = (node: Element, local: string) =>
  Array.from(node.children).filter((el) => el.namespaceURI === ns && el.localName === local);
function resources(files: Unzipped) {
  const images = new Map<string, string>();
  for (const [name, part] of Object.entries(files)) {
    if (!name.endsWith('.rels')) continue;
    const root = xmlPart(part).documentElement;
    requireWord(root.localName === 'Relationships');
    for (const item of root.children) {
      const path = item.getAttribute('Target') ?? '';
      const id = item.getAttribute('Id');
      requireWord(
        id &&
          path &&
          !/[:\\?#%]/.test(path) &&
          !path.startsWith('//') &&
          (item.getAttribute('TargetMode') ?? 'Internal') === 'Internal',
      );
      if (name === 'word/_rels/document.xml.rels' && item.getAttribute('Type') === rel + '/image') {
        const target = path.startsWith('/') ? path.slice(1) : 'word/' + path;
        requireWord(
          !images.has(id) && /^word\/media\/[^/]+\.(?:png|jpe?g)$/.test(target) && files[target],
          extra,
        );
        images.set(id, target);
      }
    }
  }
  const settings = files['word/settings.xml'];
  if (settings) {
    const root = xmlPart(settings);
    requireWord(
      !['trackRevisions', 'writeProtection', 'documentProtection'].some(
        (tag) => descendants(root, tag).length,
      ),
      complex,
    );
  }
  return images;
}

export type WordLine = {
  id: number;
  label: string;
  text: string;
  title: boolean;
  protected: boolean;
  photos: string[];
  pieces: { value: string; bold: boolean; italic: boolean; underline: boolean }[];
};
export type WordTable = { id: number; rows: { columns: { span: number; lines: WordLine[] }[] }[] };
export type WordSheet = {
  lines: WordLine[];
  blocks: (WordLine | WordTable)[];
  pictures: Map<string, Blob>;
  notes: string[];
  bytes: (changes: Map<number, string>) => Uint8Array<ArrayBuffer>;
};
function fragments(nodes: Element[]) {
  return nodes.map((node) => {
    const style = node.parentElement?.getElementsByTagNameNS(ns, 'rPr').item(0);
    function active(name: string) {
      const mark = style?.getElementsByTagNameNS(ns, name).item(0);
      return (
        !!mark && !['false', 'off', '0', 'none'].includes(mark.getAttributeNS(ns, 'val') ?? '')
      );
    }
    return {
      value: node.textContent ?? '',
      bold: active('b'),
      italic: active('i'),
      underline: active('u'),
    };
  });
}
function update(paragraph: Element, line: WordLine, text: string, prefix: string) {
  const nodes = descendants(paragraph, 't');
  if (!nodes.length) {
    const run = paragraph.ownerDocument.createElementNS(ns, prefix + 'r');
    const value = paragraph.ownerDocument.createElementNS(ns, prefix + 't');
    run.appendChild(value);
    paragraph.appendChild(run);
    nodes.push(value);
  }
  const pieces = editRuns(
    nodes.map((node) => node.textContent ?? ''),
    text,
  );
  requireWord(pieces.length === nodes.length && pieces.join('') === text && !line.protected);
  nodes.forEach((node, i) => {
    if (node.textContent === pieces[i]) return;
    node.textContent = pieces[i];
    if (/^\s|\s$/.test(pieces[i])) node.setAttributeNS(xml, 'xml:space', 'preserve');
  });
}

// Never render DOCX markup as HTML. React receives plain text and a limited
// set of supported visual attributes, grouped by original paragraph and cell.
export function openWord(bytes: Uint8Array): WordSheet {
  try {
    const files = readArchive(bytes);
    const images = resources(files);
    const parsed = xmlPart(files[doc]);
    const root = parsed.documentElement;
    const [body] = children(root, 'body');
    requireWord(root.namespaceURI === ns && root.localName === 'document' && body);
    for (const name of [
      'del',
      'ins',
      'moveTo',
      'moveFrom',
      'sdt',
      'customXml',
      'permissionStart',
      'permStart',
      'rPrChange',
      'pPrChange',
      'delText',
      'trackRevisions',
    ])
      requireWord(!descendants(body, name).length, complex);
    requireWord(
      !['altChunk', 'txbxContent', 'object', 'pict', 'hyperlink', 'subDoc'].some(
        (tag) => descendants(body, tag).length,
      ),
      extra,
    );
    const paragraphs = descendants(body, 'p');
    requireWord(
      paragraphs.length > 0 && paragraphs.length <= 300,
      'This editor handles up to 300 paragraphs. Split the document in Word first.',
    );
    const blocks: WordSheet['blocks'] = [];
    const lines: WordLine[] = [];
    const pictures = new Map<string, Blob>();
    let table = 0;
    let n = 0;
    let fields = 0;
    function line(p: Element, label: string) {
      const id = lines.length;
      requireWord(p === paragraphs[id], extra);
      const textNodes = descendants(p, 't');
      const pieces = fragments(textNodes);
      const text = pieces.map((piece) => piece.value).join('');
      requireWord(
        legalLine(text),
        'A paragraph is too long or uses an unsupported character. Check it in Word.',
      );
      const title = /^(Heading|Title|Subtitle)/i.test(
        descendants(p, 'pStyle')[0]?.getAttributeNS(ns, 'val') ?? '',
      );
      const photos = descendants(p, 'blip', draw).map((image) => {
        const target = images.get(image.getAttributeNS(rel, 'embed') ?? '');
        requireWord(target, extra);
        if (!pictures.has(target))
          pictures.set(
            target,
            new Blob([new Uint8Array(files[target])], {
              type: target.endsWith('.png') ? 'image/png' : 'image/jpeg',
            }),
          );
        return target;
      });
      const field =
        fields > 0 ||
        ['fldSimple', 'fldChar', 'instrText'].some((tag) => descendants(p, tag).length > 0);
      for (const boundary of descendants(p, 'fldChar')) {
        const action = boundary.getAttributeNS(ns, 'fldCharType');
        if (action === 'begin') fields++;
        if (action === 'end') fields--;
        requireWord(fields >= 0, extra);
      }
      const locked =
        field ||
        [
          'br',
          'tab',
          'cr',
          'sym',
          'noBreakHyphen',
          'softHyphen',
          'footnoteReference',
          'endnoteReference',
        ].some((tag) => descendants(p, tag).length > 0) ||
        (!textNodes.length && photos.length > 0);
      const record = { id, label, text, title, photos, pieces, protected: locked };
      lines.push(record);
      return record;
    }
    for (const item of body.children) {
      requireWord(item.namespaceURI === ns, extra);
      if (['sectPr', 'bookmarkStart', 'bookmarkEnd', 'proofErr'].includes(item.localName)) continue;
      if (item.localName === 'p') blocks.push(line(item, 'Paragraph ' + ++n));
      else {
        requireWord(item.localName === 'tbl' && !descendants(item, 'tbl').length, extra);
        table++;
        const rows = children(item, 'tr').map((tr, row) => {
          const columns = children(tr, 'tc').map((tc, column) => {
            const contents = children(tc, 'p');
            const label = 'Table ' + table + ', row ' + (row + 1) + ', column ' + (column + 1);
            const span = Number(descendants(tc, 'gridSpan')[0]?.getAttributeNS(ns, 'val') ?? 1);
            requireWord(Number.isInteger(span) && span > 0 && span <= 64, extra);
            return {
              span,
              lines: contents.map((p, k) =>
                line(p, label + (contents.length > 1 ? ', paragraph ' + (k + 1) : '')),
              ),
            };
          });
          requireWord(columns.length && columns.length <= 64, extra);
          return { columns };
        });
        requireWord(rows.length, extra);
        blocks.push({ id: table, rows });
      }
    }
    requireWord(!fields && lines.length === paragraphs.length, extra);
    requireWord(
      descendants(body, 'drawing').length === lines.reduce((s, p) => s + p.photos.length, 0),
      extra,
    );
    const notes: string[] = [];
    if (
      Object.keys(files).some((name) =>
        /^word\/(header|footer|footnotes|endnotes)\d*\.xml/.test(name),
      )
    )
      notes.push('Headers, footers and notes stay in the Word file.');
    if (lines.some((line) => line.protected && line.text))
      notes.push('Lines with fields or special spacing are read-only.');
    const prefix = root.prefix ? root.prefix + ':' : '';
    return {
      blocks,
      lines,
      pictures,
      notes,
      bytes(changes) {
        requireWord(changes.size && changes.size <= lines.length);
        const output = parsed.cloneNode(true) as Document;
        const copies = descendants(output.getElementsByTagNameNS(ns, 'body')[0], 'p');
        for (const [id, text] of changes) {
          requireWord(Number.isInteger(id) && lines[id] && !lines[id].protected && legalLine(text));
          update(copies[id], lines[id], text, prefix);
        }
        requireWord(
          copies.some((p) => descendants(p, 't').some((node) => node.textContent?.trim())),
          'Keep at least one line of text in this manual.',
        );
        const xmlText = new XMLSerializer().serializeToString(output);
        const body = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + xmlText);
        requireWord(
          body.length <= 8 * m &&
            Object.entries(files).reduce(
              (s, [key, file]) => s + (key === doc ? body.length : file.length),
              0,
            ) <=
              24 * m,
          'The edited Word document is too large.',
        );
        const revised = zipSync({ ...files, [doc]: body }, { level: 4 });
        requireWord(revised.length <= 8 * m, 'The edited Word file must be 8 MiB or smaller.');
        return revised;
      },
    };
  } catch (reason) {
    if (reason instanceof WordIssue) throw reason;
    throw new WordIssue(invalid);
  }
}
