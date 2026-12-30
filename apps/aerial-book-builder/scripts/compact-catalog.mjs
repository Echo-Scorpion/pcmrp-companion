// Shared, build-only spelling table for the desktop and the three private sites.
// No extra site endpoint, runtime import or language-specific HTTP request.
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureVocabulary, handheldKeys } from './capture-vocabulary.mjs';
export { handheldKeys };
import { currentCatalog, languages, registeredScopes } from './interface-catalog.mjs';

const base = fileURLToPath(new URL('../src/localization/', import.meta.url));
const catalog = resolve(base, 'catalog.ts');
const phone = resolve(base, '../handheld/labels.ts');

// Decode just the language selected. Most columns fit into one string.
// Fall back to a JSON array for any column containing the separator.
export function columnSource(labels) {
  if (labels.some((label) => label.includes('\t')))
    return 'JSON.parse(' + JSON.stringify(JSON.stringify(labels)) + ')';
  return JSON.stringify(labels.join('\t')) + '.split("\\t")';
}

// Private-use characters are single code units and never interpreted by the UI.
// Encode only a complete, approved column, and only if it gets smaller. The
// table is local to this column so opening a page does not decode other languages.
const markers = /[\ue000-\uf8ff]/u;
const word = /[\p{L}\p{M}]+/gu;
export function packedColumnSource(labels) {
  const original = columnSource(labels);
  if (labels.some((label) => label.includes('\t') || markers.test(label))) return original;
  const counts = new Map();
  const text = labels.join('\t');
  for (const match of text.matchAll(word)) {
    const token = match[0];
    if (token.length > 1) counts.set(token, 1 + (counts.get(token) ?? 0));
  }
  const savings = [];
  for (const [token, count] of counts) {
    const bytes = Buffer.byteLength(token);
    // Each reference takes 3 UTF-8 bytes. The table stores the word once and a separator.
    const gain = (bytes - 3) * count - bytes - 2;
    if (gain > 0) savings.push({ token, gain });
  }
  if (!savings.length) return original;
  const table = savings
    .sort((a, b) => b.gain - a.gain)
    .slice(0, 512)
    .map(({ token }) => token);
  const replacements = new Map(table.map((token, i) => [token, String.fromCharCode(0xe000 + i)]));
  const encoded = text.replace(word, (token) => replacements.get(token) ?? token);
  const packed =
    'restore(' +
    [
      JSON.stringify(encoded),
      columnSource(table),
      labels.length,
      text.length,
      checkColumn(text),
    ].join(',') +
    ')';
  return Buffer.byteLength(packed) < Buffer.byteLength(original) ? packed : original;
}

// Catch damaged or transposed words of the same length. This guards the table
// alignment only. Release signing authenticates the application as before.
function checkColumn(text) {
  let sum = 0;
  for (let i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) | 0;
  return sum;
}
// One synchronous decoder in the generated module. Assert the table and row
// boundaries before returning anything, since neighboring labels can differ in meaning.
export const decoderSource =
  'const checkColumn=' +
  checkColumn.toString() +
  ';\n' +
  String.raw`function restore(packed, table, rows, width, check) {
  function invalid() { throw Error('Invalid label column'); }
  if (!table.length || table.length > 512 || table.some((word) => !word || /[\ue000-\uf8ff\t]/u.test(word))) invalid();
  const text = packed.replace(/[\ue000-\uf8ff]/gu, (mark) => {
    const i = mark.charCodeAt(0) - 0xe000;
    if (i >= table.length) invalid();
    return table[i];
  });
  if (text.length !== width || checkColumn(text)!==check) invalid();
  const result = text.split('\t');
  if (result.length !== rows) invalid();
  return result;
}`;

// Both the desktop and Capture bundle the same synchronous decoder offline.
// Handheld has a smaller vocabulary and still uses local spelling tables.
// Common words recur beyond DEFLATE's 32 KiB window. Keep the table in
// this column so changing languages never expands a second translation.
// The 192 most frequent tokens take one byte. A two-byte reference starts
// with 11 and carries a 14-bit table index in the remaining bits.
function packWords(text) {
  if (text.includes('\0')) return;
  const tokens = text.match(/[\p{L}\p{M}]+|./gsu);
  if (!tokens) return;
  const count = new Map();
  for (const token of tokens) count.set(token, (count.get(token) ?? 0) + 1);
  if (count.size > 16384) return;
  const ranked = [...count.keys()].sort((a, b) => count.get(b) - count.get(a));
  // Related spellings share long prefixes. Keep those close in the table.
  const words = [...ranked.slice(0, 192), ...ranked.slice(192).sort()];
  const ids = new Map(words.map((word, i) => [word, i]));
  const table = Buffer.from(words.join('\0'));
  const stream = Buffer.alloc(tokens.length * 2);
  let end = 0;
  for (const token of tokens) {
    const id = ids.get(token);
    if (id >= 192) stream[end++] = 192 | (id >> 8);
    stream[end++] = id & 255;
  }
  const data = Buffer.concat([table, stream.subarray(0, end)]);
  return { packed: deflateRawSync(data, { level: 9 }), width: data.length, table: table.length };
}

export function desktopColumnSource(labels, { words = false } = {}) {
  const text = labels.join('\t');
  if (labels.some((label) => label.includes('\t'))) return columnSource(labels);
  const bytes = Buffer.from(text);
  if (bytes.toString() !== text) throw Error('Invalid label encoding');
  const packed = deflateRawSync(bytes, { level: 9 });
  const check = checkColumn(text);
  const shorter = words && packWords(text);
  if (shorter && shorter.packed.length + 20 < packed.length) {
    return `expand('${shorter.packed.toString('base64')}',${shorter.width},${labels.length},${check},${shorter.table},${text.length})`;
  }
  return `expand('${packed.toString('base64')}',${bytes.length},${labels.length},${check})`;
}

export const desktopDecoderSource =
  "import { inflateSync } from 'fflate';\n" +
  'const checkColumn=' +
  checkColumn.toString() +
  ';\n' +
  String.raw`function expand(packed, width, rows, check, tableWidth, length) {
  try {
    const raw = atob(packed);
    const input = new Uint8Array(raw.length);
    for (let i=0; i<raw.length; i++) input[i] = raw.charCodeAt(i);
    // One extra byte detects a result truncated to the output buffer.
    const bytes = inflateSync(input, { out: new Uint8Array(width + 1) });
    if (bytes.length !== width) throw Error();
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    let text;
    if (tableWidth === undefined) {
      text = decoder.decode(bytes);
    } else {
      if (!(tableWidth > 0 && tableWidth < width && length > 0)) throw Error();
      const words = decoder.decode(bytes.subarray(0, tableWidth)).split('\0');
      if (words.length > 16384 || words.includes('')) throw Error();
      const tokens = [];
      let size = 0;
      for (let i = tableWidth; i < width; i++) {
        let id = bytes[i];
        if (id >= 192) {
          if (++i >= width) throw Error();
          id = ((id & 63) << 8) | bytes[i];
          if (id < 192) throw Error();
        }
        const token = words[id];
        if (!token || (size += token.length) > length) throw Error();
        tokens.push(token);
      }
      if (size !== length) throw Error();
      text = tokens.join('');
    }
    if (checkColumn(text) !== check) throw Error();
    const labels = text.split('\t');
    if (labels.length === rows) return labels;
  } catch { /* Reject a damaged column in full. */ }
  throw Error('Invalid label column');
}`;

export function catalogModule(kind, watch = () => {}, capture) {
  const compressed = kind === 'application' || kind === 'capture';
  const pack = compressed
    ? (labels) => desktopColumnSource(labels, { words: kind === 'application' })
    : packedColumnSource;
  if (!currentCatalog()) throw Error('Refresh the registered language imports before packing.');
  const read = (file) => {
    watch(file);
    return readFileSync(file, 'utf8');
  };
  // Align columns by English key, never by JSON property order. The scopes
  // come from the same list as the static editor and test imports.
  let keys = kind === 'handheld' ? handheldKeys(read(phone)) : undefined;
  const vocabulary = kind === 'capture' ? (capture ?? captureVocabulary(read)) : undefined;
  const columns = [];
  for (const code of languages) {
    const labels = Object.create(null);
    for (const scope of registeredScopes())
      Object.assign(labels, JSON.parse(read(resolve(base, scope, code + '.json'))));
    keys ??= vocabulary ? vocabulary.select(Object.keys(labels)) : Object.keys(labels);
    if (kind === 'application' && Object.keys(labels).length !== keys.length)
      throw Error('Check the control count in ' + code);
    const values = keys.map((key) => {
      if (typeof labels[key] !== 'string' || !labels[key].trim())
        throw Error('Missing control in ' + code + ' · ' + key);
      return labels[key];
    });
    columns.push('get ' + JSON.stringify(code) + '(){return unpack(' + pack(values) + ');}');
  }
  return [
    compressed ? desktopDecoderSource : decoderSource,
    'let keys;',
    'function unpack(words){',
    'keys ??= ' + pack(keys) + ';',
    "if (keys.length !== words.length) throw Error('Invalid label column');",
    'const labels=Object.create(null);',
    'for(let i=0;i<keys.length;i++)labels[keys[i]]=words[i];',
    'return [labels];',
    '}',
    'export const catalogs={' + columns.join(',') + '};',
  ].join('\n');
}

export function compactCatalog(kind = 'application') {
  let capture;
  return {
    name: 'companion-interface-catalog',
    enforce: 'pre',
    apply: 'build',
    load(id) {
      if (resolve(id) !== catalog) return null;
      const watch = (file) => this.addWatchFile(file);
      if (kind === 'capture')
        capture = captureVocabulary((file) => {
          watch(file);
          return readFileSync(file, 'utf8');
        });
      return catalogModule(kind, watch, capture);
    },
    buildEnd(error) {
      if (error || kind === 'application') return;
      if (kind === 'capture') {
        if (!capture) return this.error('Missing Capture vocabulary.');
        capture.checkImports(this);
        return;
      }
      // A new consumer outside the shared reader must also declare its keys.
      const core = resolve(base, 'core.ts');
      const entry = [...this.getModuleIds()].find((id) => resolve(id) === core);
      const importers = entry && this.getModuleInfo(entry)?.importers;
      if (!importers?.length || importers.some((id) => resolve(id) !== phone))
        this.error('Review the vocabulary used by this handheld site.');
    },
  };
}
