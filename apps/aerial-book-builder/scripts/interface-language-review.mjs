// Offline QA helper only. It neither imports drafts into the application nor
// writes files under src. Passing these structural checks does not mean a
// translation is correct. A reviewer must still read it in its actual context.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectLabels, digest, mask } from './interface-language-drafts.mjs';
import { dictionaryKeys } from './interface-control-audit.mjs';

const directory = fileURLToPath(new URL('../../../tmp/languages61/', import.meta.url));
const latin = /\p{Script=Latin}/u;
const scripts = {
  pt: latin,
  de: latin,
  uk: /\p{Script=Cyrillic}/u,
  nl: latin,
  it: latin,
  pl: latin,
  vi: latin,
  zh: /\p{Script=Han}/u,
  sk: latin,
  ht: latin,
  no: latin,
  fr: latin,
  km: /\p{Script=Khmer}/u,
  ja: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u,
  ar: /\p{Script=Arabic}/u,
  si: /\p{Script=Sinhala}/u,
  fil: latin,
  th: /\p{Script=Thai}/u,
  my: /\p{Script=Myanmar}/u,
};

function checkLanguage(code) {
  if (typeof code !== 'string' || !Object.hasOwn(scripts, code))
    throw Error('Choose an additional interface language.');
}

const variable = /\{\w+\}|\n/g;
const token = /\[\[([1-9]\d*)\]\]/g;
const importedControl =
  /[\p{Cc}\p{Cs}\u061c\u200b\u200e\u200f\u2028-\u202e\u2066-\u206f\ufeff\ufffd]/u;
const references =
  /\b(?:Companion|UTEM|Windows|pc\/MRP|MRP|API|PDF|CSV|QR|URL|Excel|SharePoint|MiB|GiB|SHA-256)\b|\p{Number}+(?:[.,]\p{Number}+)*/gu;

function reviewOne(english, raw, code) {
  if (typeof raw !== 'string' || !raw.trim()) return { reason: 'type' };
  const text = raw.trim();
  if (text === mask(english)) return { reason: 'unchanged' };
  if (
    importedControl.test(raw) ||
    /[<>{}]|(?:https?|file|mailto|javascript|data):|www\./iu.test(text)
  )
    return { reason: 'unsafe' };
  if (raw.length > Math.max(140, english.length * 6) || /(.{3,})\1{5}/u.test(text))
    return { reason: 'repetition-or-length' };
  const positions = english.match(variable) ?? [];
  const found = Array.from(text.matchAll(token), (match) => Number(match[1]));
  const plain = text.replace(token, '');
  if (
    plain.includes('[[') ||
    plain.includes(']]') ||
    found.length !== positions.length ||
    positions.some((_, index) => !found.includes(index + 1))
  )
    return { reason: 'placeholder' };
  // Keep line breaks between the same groups of variables. Within a sentence
  // placeholders can move to accommodate different grammatical word order.
  const lines = positions
    .map((value, index) => (value === '\n' ? index + 1 : null))
    .filter(Boolean);
  if (
    lines.some((id) => found[id - 1] !== id || found.slice(0, id - 1).some((other) => other > id))
  )
    return { reason: 'line-break' };
  const expected = (english.replace(variable, '').match(references) ?? []).sort();
  const actual = (plain.match(references) ?? []).sort();
  if (expected.length !== actual.length || expected.some((value, index) => value !== actual[index]))
    return { reason: 'reference' };
  if (!scripts[code].test(plain.replace(references, ''))) return { reason: 'script' };
  const candidate = text.replace(token, (_, n) => positions[Number(n) - 1]);
  return { candidate };
}

export function reviewRows(code, index, rows, { sourceHash, currentLabels, primary }) {
  checkLanguage(code);
  if (
    !Array.isArray(index?.labels) ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length !== index.labels.length
  )
    throw Error('Drafts and frozen labels must have the same number of rows.');
  if (
    index.sha256 !== sourceHash ||
    digest(index.labels.map(({ key }) => mask(key))) !== sourceHash ||
    new Set(index.labels.map((row) => row.key)).size !== rows.length
  )
    throw Error('The source digest or label order changed.');
  const result = {
    status: 'needs-review',
    language: code,
    sourceHash,
    indexHash: digest(index),
    draftHash: digest(rows),
    candidates: [],
    rejected: [],
    skipped: { primary: 0, retired: 0, empty: 0 },
  };
  for (const [position, input] of rows.entries()) {
    const { key, scopes } = index.labels[position];
    if (primary.has(key)) {
      result.skipped.primary++;
      continue;
    }
    if (!currentLabels.has(key)) {
      result.skipped.retired++;
      continue;
    }
    if (input === null || input === '') {
      result.skipped.empty++;
      continue;
    }
    const { candidate, reason } = reviewOne(key, input, code);
    if (reason) result.rejected.push({ position, reason });
    else result.candidates.push({ position, key, scopes, candidate });
  }
  return result;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4) throw Error('Supply the locale and the original source SHA-256.');
  const [code, sourceHash] = process.argv.slice(2);
  checkLanguage(code);
  const index = readJson(resolve(directory, 'source-index.json'));
  const rows = readJson(resolve(directory, code + '.json'));
  if (digest(readJson(resolve(directory, 'source.json'))) !== sourceHash)
    throw Error('The source file has changed. Check the original batch.');
  // Keep the existing report field for compatibility. Protect every
  // registered, authored translation from being replaced by a machine draft.
  const primary = dictionaryKeys()[code];
  const currentLabels = new Set(collectLabels().map(({ key }) => key));
  const report = reviewRows(code, index, rows, { sourceHash, currentLabels, primary });
  writeFileSync(resolve(directory, code + '.review.json'), JSON.stringify(report, null, 2), {
    encoding: 'utf8',
    flag: 'wx',
  });
  console.log(
    JSON.stringify({
      code,
      sourceHash,
      candidates: report.candidates.length,
      rejected: report.rejected.length,
      skipped: report.skipped,
    }),
  );
}
