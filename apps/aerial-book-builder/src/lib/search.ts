/**
 * Operator search across desktop lists. Keep the grammar in sync with pcmrp.search.
 * Terms joined by & can match different fields in the same row. Plain terms are substrings.
 */
export function compileSearch(query: string) {
  const terms: string[][] = [[]];
  for (const token of query.toLowerCase().match(/\\[&*%_\\]|[\s\S]/gu) ?? []) {
    if (token === '&') terms.push([]);
    else terms[terms.length - 1].push(token);
  }
  const tests = terms.flatMap((term) => {
    while (term.length && !term[term.length - 1].trim()) term.pop();
    const first = term.findIndex((char) => !!char.trim());
    if (first < 0) return [];
    const tokens = term.slice(first);
    if (tokens[0] !== '*' && tokens[tokens.length - 1] !== '*') {
      tokens.unshift('%');
      tokens.push('%');
    }
    const pieces: (string | symbol)[] = [];
    for (const token of tokens) {
      if (token === '*' || token === '%') {
        if (pieces[pieces.length - 1] !== many) pieces.push(many);
      } else
        pieces.push(
          token === '_' ? one : token.startsWith('\\') && token.length > 1 ? token.slice(1) : token,
        );
    }
    const start = pieces[0] === many;
    const end = pieces[pieces.length - 1] === many;
    const core = pieces.slice(Number(start), pieces.length - Number(end));
    if (core.every((piece) => typeof piece === 'string')) {
      const word = core.join('');
      return [
        (value: string) =>
          start && end
            ? value.includes(word)
            : start
              ? value.endsWith(word)
              : end
                ? value.startsWith(word)
                : value === word,
      ];
    }
    return [(value: string) => matchPattern(pieces, value)];
  });
  return (...values: readonly (string | number | null | undefined)[]) => {
    if (!tests.length) return true;
    const fields = values
      .filter((value) => value != null)
      .map((value) => String(value).toLowerCase());
    return tests.every((test) => fields.some(test));
  };
}

const many = Symbol('any run');
const one = Symbol('one character');

// Greedy glob with one retry point: a long sequence of stars cannot cause exponential backtracking.
function matchPattern(pattern: readonly (string | symbol)[], value: string): boolean {
  const chars = Array.from(value);
  let cursor = 0,
    piece = 0,
    lastStar = -1,
    restart = 0;
  while (cursor < chars.length) {
    if (pattern[piece] === many) {
      lastStar = piece++;
      restart = cursor;
    } else if (pattern[piece] === one || pattern[piece] === chars[cursor]) {
      cursor++;
      piece++;
    } else if (lastStar >= 0) {
      cursor = ++restart;
      piece = lastStar + 1;
    } else return false;
  }
  while (pattern[piece] === many) piece++;
  return piece === pattern.length;
}
