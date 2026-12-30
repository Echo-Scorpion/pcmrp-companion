import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { BinderEntries } from './BinderEntries';
import { binderTarget, checkedHistory, findingProblem } from './binderReview';
import type { BinderFinding } from './generated/types.gen';
import { context } from './reportTestFixtures';
import { printRequest } from './reportPrintTestFixtures';

const request = printRequest();
const selected = binderTarget('book', request.selection, request.device_id, request.submission_id);
const command = crypto.randomUUID();
const pages = [
  { name: 'Cover', pages: 1 },
  { name: 'Work order', pages: 3 },
  { name: 'Drawing', pages: 8 },
];
const check: BinderFinding = {
  packet: 3,
  finding: 'partial',
  checker: 'JK',
  missing_pages: '2-3,5',
  reprint_reason: 'jam',
};
const checks = [
  check,
  { ...check, packet: 2, finding: 'present' as const, missing_pages: '', reprint_reason: null },
  { ...check, packet: 1, finding: 'present' as const, missing_pages: '', reprint_reason: null },
].map((check, i) => ({
  revision: 3 - i,
  check,
  command_id: i === 0 ? command : crypto.randomUUID(),
  recorded_at: '2026-12-17T12:34:56Z',
}));
const reply = {
  context,
  contract: 'companion-v1' as const,
  history: { target: selected, revision: 3, checks, before: null },
};

it('shows who checked each packet, missing pages and a reason without exposing Windows or account identifiers', () => {
  const history = checkedHistory(reply, selected, pages, null, { command, check, expected: 2 });
  const html = renderToStaticMarkup(createElement(BinderEntries, { history, pages }));
  expect(html).toContain('JK');
  expect(html).toContain('Drawing');
  expect(html).toContain('2-3,5');
  expect(html).toContain('Paper jam');
  expect(html).not.toContain(context.actor_sid);
  expect(html).not.toContain(request.device_id);
  expect(html).not.toContain(request.printer_name);
  expect(html).not.toContain(command);
  expect(html).not.toContain('<button');
});

it('will not display a check for the wrong employee, device, group, original or ordinal', () => {
  const other = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
  expect(() => checkedHistory({ ...reply, context: other }, selected, pages, null)).toThrow();
  for (const changes of [
    { device_id: crypto.randomUUID() },
    { group_id: crypto.randomUUID() },
    { sha256: 'f'.repeat(64) },
    { expected_context: other },
    { kind: 'individual' as const },
  ]) {
    expect(() => checkedHistory(reply, { ...selected, ...changes }, pages, null)).toThrow();
  }
  expect(() => checkedHistory(reply, selected, pages.slice(0, 2), null)).toThrow();
  expect(() =>
    checkedHistory(
      { ...reply, history: { ...reply.history, checks: checks.slice(0, 1) } },
      selected,
      pages,
      null,
    ),
  ).toThrow();
});

it('does not treat a 200 reply or another amendment as acknowledgment of the exact check', () => {
  for (const attempted of [
    { command: crypto.randomUUID(), check, expected: 2 },
    { command, check: { ...check, checker: 'AB' }, expected: 2 },
    { command, check, expected: 1 },
  ]) {
    expect(() => checkedHistory(reply, selected, pages, null, attempted)).toThrow();
  }
});

it('requires precise page ranges for the selected packet and no arbitrary text', () => {
  expect(findingProblem(check, pages)).toBe('');
  for (const missing_pages of [
    '',
    '0',
    '-1',
    '9',
    '1-8',
    '1,1',
    '2-4,3',
    '4-2',
    '1, 3',
    'free text',
  ]) {
    expect(findingProblem({ ...check, missing_pages }, pages)).toBeTruthy();
  }
  expect(findingProblem({ ...check, packet: 2 }, pages)).toBeTruthy();
  expect(findingProblem({ ...check, checker: 'not initials' }, pages)).toBeTruthy();
});
