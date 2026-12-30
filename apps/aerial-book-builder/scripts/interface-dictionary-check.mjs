// Source-only check. Run from the desktop project with a completed scope
// before registering it in src/localization/core.ts. Does not import drafts.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectLabels } from './interface-language-drafts.mjs';
import { registeredScopes, languages, currentCatalog } from './interface-catalog.mjs';

const base = fileURLToPath(new URL('../src/localization/', import.meta.url));
const languageFiles = languages.map((key) => key + '.json').sort();
function sameItems(left, right) {
  return left.length === right.length && left.every((item, id) => item === right[id]);
}
const placeholders = (value) => (value.match(/\{\w+\}/g) ?? []).sort();
// The order can change with the language. Each number or placeholder must
// stay attached to its original unit. Preserve repeated limits independently.
const fileSizes = (value) =>
  Array.from(
    value.matchAll(/([+-]?\d+(?:[.,]\d+)?|\{\w+\})\s*([KMG]i?B)(?![A-Za-z0-9_])/g),
    ([, size, unit]) => size.replace(',', '.') + unit,
  ).sort();
const fixed = (value) =>
  (value.match(/\b(?:REMOVE|UTEM|Companion|Windows|Excel|CSV|QR|PDF|WebM|MP4)\b/g) ?? []).sort();
const invalid = /[\p{Cc}\p{Cs}\u061C\u200E\u200F\u202A-\u202E\u2066-\u206F\uFFFD]/u;

export function compareLabels(english, phrase) {
  if (typeof phrase !== 'string' || !phrase.trim()) return 'empty';
  if (
    invalid.test(phrase.replace(/\n/g, '')) ||
    phrase.split('\n').length !== english.split('\n').length
  )
    return 'invalid text';
  if (
    !sameItems(placeholders(english), placeholders(phrase)) ||
    /[{}]/.test(phrase.replace(/\{\w+\}/g, ''))
  )
    return 'placeholder mismatch';
  if (!sameItems(fileSizes(english), fileSizes(phrase))) return 'file size or unit changed';
  if (english.includes('REMOVE') && !/\bREMOVE\b/.test(phrase))
    return 'literal confirmation missing';
  if (english === 'Vault' && phrase !== 'Vault') return 'Vault product name changed';
  // These identifiers are written into the workbook and read back literally.
  // The surrounding directions may use any language or word order.
  if (english.includes('in Review.') && !/\bReview\b/.test(phrase)) return 'Excel heading missing';
  if (/(?:Cards sheet|sheet Cards)/.test(english) && !/\bCards\b/.test(phrase))
    return 'Cards sheet missing';
  if (english.includes('Translate sheet') && !/\bTranslate\b/.test(phrase))
    return 'Translate sheet missing';
  if (english.includes('Reference sheet') && !/\bReference\b/.test(phrase))
    return 'Reference sheet missing';
  if (english.includes('Translation column') && !/\bTranslation\b/.test(phrase))
    return 'Translation column missing';
  if (english.includes('through Source.') && !/\bSource\b/.test(phrase))
    return 'Source column missing';
  if (english.includes('IDs such as 007') && !/\b007\b/.test(phrase))
    return 'padded ID missing';
  // LeanRecovery appends the employee's code directly to this prefix.
  if (
    english.endsWith('TR/') &&
    (!phrase.endsWith('TR/') || phrase.indexOf('TR/') !== phrase.length - 3)
  )
    return 'training pass prefix changed';
  for (const command of ['Expected:', 'Why:', 'Warning:']) {
    if (english.includes('\n' + command + ' ') && !phrase.includes('\n' + command + ' '))
      return 'missing procedure command ' + command;
  }
  for (const literal of [
    '*UPR* & *CIS*',
    'KB/BIN-24/2',
    'E-18__GAUGE.pdf',
    'BIN-24',
    'INS-10',
    'J-55',
    'Code 39',
    'CC0',
    'ZIP',
    'Hugging Face',
    ' GB',
    '.xlsx',
    '.csv',
    '.tsv',
  ]) {
    if (english.includes(literal) && !phrase.includes(literal.trim()))
      return 'missing ' + literal.trim();
  }
  const paper = english.match(/\d+(?:\.\d+)? × \d+(?:\.\d+)? (?:in|mm)$/);
  if (paper && !phrase.includes(paper[0])) return 'paper size or units changed';
  if (english.endsWith('(') && !phrase.endsWith('(')) return 'missing open parenthesis';
  return null;
}

export function checkDictionaries(scopes = registeredScopes()) {
  if (!currentCatalog()) throw Error('Run node scripts/interface-catalog.mjs --write first.');
  const catalog = new Set(collectLabels().map((row) => row.key));
  const known = new Set(),
    issues = [],
    warnings = [];
  for (const scope of scopes) {
    if (!/^[A-Za-z]+$/.test(scope)) throw Error('Unknown dictionary scope.');
    const directory = resolve(base, scope);
    const files = readdirSync(directory)
      .filter((name) => name.endsWith('.json'))
      .sort();
    if (!sameItems(files, languageFiles)) throw Error('Missing or unexpected language in ' + scope);
    let reference;
    for (const file of files) {
      const source = readFileSync(resolve(directory, file), 'utf8');
      const map = JSON.parse(source);
      const keys = Object.keys(map);
      // One entry per line lets us detect a duplicated key hidden by JSON.parse.
      if (
        !keys.length ||
        keys.length !== source.split('\n').filter((line) => /^\s*"/.test(line)).length
      )
        throw Error('Check duplicate keys or formatting in ' + scope + '/' + file);
      if (reference && !sameItems(keys, reference))
        throw Error('Key/order mismatch in ' + scope + '/' + file);
      if (!reference) {
        for (const key of keys) {
          if (!catalog.has(key)) issues.push([scope, 'unrecognized source', key]);
          if (known.has(key)) issues.push([scope, 'overlap', key]);
          known.add(key);
        }
        reference = keys;
      }
      for (const key of keys) {
        const issue = compareLabels(key, map[key]);
        if (issue) issues.push([scope, file, issue, key]);
        if (typeof map[key] === 'string' && !sameItems(fixed(key), fixed(map[key])))
          warnings.push([scope, file, key]);
      }
    }
  }
  const missing = [...catalog].filter((key) => !known.has(key));
  return { languages: languageFiles.length, keys: known.size, missing, issues, warnings };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkDictionaries([...new Set([...registeredScopes(), ...process.argv.slice(2)])]);
  const { languages, keys, missing, issues, warnings } = result;
  console.log(
    JSON.stringify({
      languages,
      keys,
      missingMessages: missing.length,
      issues: issues.slice(0, 35),
      issueCount: issues.length,
      referenceReview: warnings.length,
    }),
  );
  if (issues.length || missing.length) process.exitCode = 1;
}
