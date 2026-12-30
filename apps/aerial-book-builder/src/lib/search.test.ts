import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { compileSearch } from './search';

const examples: [string, string[], boolean][] = JSON.parse(
  readFileSync(new URL('../../../../contracts/search-examples.json', import.meta.url), 'utf8'),
);
it.each(examples)('matches the service query %j against %j', (query, fields, expected) => {
  expect(compileSearch(query)(...fields)).toBe(expected);
});
