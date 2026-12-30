import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AgentApprovalForm } from './AgentApprovalForm';
import { LastAnswer } from './AgentConnections';
import { permittedSelection, type AgentScope } from './agentTools';
import { validLocator } from './agentClient';
import type { UserAccessResponse } from './generated/types.gen';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));

const inventory = [
  'find_inventory',
  'part_details',
  'explain_demand',
  'work_order_components',
] as const;
const shop = ['find_procedures', 'procedure_steps', 'skills_coverage', 'kanban_card'] as const;
const all = [...inventory, ...shop];
const code = '4294967295-012345abcdef';

function access(mask = 31): UserAccessResponse {
  const enabled: NonNullable<UserAccessResponse['systems']>['enabled'] = [];
  if (mask & 1) enabled.push('agent-api');
  if (mask & 2) enabled.push('procedures');
  if (mask & 4) enabled.push('skills');
  if (mask & 8) enabled.push('kanban');
  return {
    contract: 'companion-v1',
    context: {
      instance_id: '11111111-1111-4111-8111-111111111111',
      actor_sid: 'S-1-5-21-1-2-3-1001',
    },
    role: 'Operator',
    permissions: {
      assign_part_types: false,
      manage_part_types: false,
      manage_users: false,
      submit_suggestions: false,
    },
    systems: { revision: '4', enabled, supervised: mask & 16 ? ['skills'] : [] },
  };
}

function form(locator: string, scopes: AgentScope[], busy = false, mask = 31, replacing = false) {
  return renderToStaticMarkup(
    createElement(AgentApprovalForm, {
      access: access(mask),
      begin: vi.fn(),
      setLocator: vi.fn(),
      setScopes: vi.fn(),
      codeRef: null,
      locator,
      scopes,
      busy,
      replacing,
    }),
  );
}

it('allows exactly the independent tools granted for every access profile and selection', () => {
  for (let mask = 0; mask < 32; mask++) {
    const employee = access(mask);
    const allowed = new Set<AgentScope>(inventory);
    if (mask & 2) {
      allowed.add('find_procedures');
      allowed.add('procedure_steps');
    }
    if ((mask & 20) === 20) allowed.add('skills_coverage');
    if (mask & 8) allowed.add('kanban_card');
    if (mask & 1) {
      const view = form('', [], false, mask);
      expect(view.match(/type="checkbox"/g)).toHaveLength(allowed.size);
      for (const scope of all)
        expect(view.includes('id="agent-title-' + scope + '"')).toBe(allowed.has(scope));
      expect(view).not.toContain('checked=""');
    }
    for (let bits = 0; bits < 256; bits++) {
      const picked = all.filter((_, i) => bits & (1 << i));
      const ok =
        !!(mask & 1) &&
        picked.length >= 1 &&
        picked.length <= 4 &&
        picked.every((key) => allowed.has(key));
      expect(permittedSelection(employee, picked)).toBe(ok);
      expect(permittedSelection(employee, [...picked].reverse())).toBe(ok);
      if (picked.length) expect(permittedSelection(employee, [...picked, picked[0]])).toBe(false);
    }
  }
});

it('rejects the entire overlong process code and explains exactly when an approval is ready', () => {
  for (const [locator, valid] of [
    ['', false],
    ['1-012345abcdef', true],
    [code, true],
    [code + '0', false],
    [code.slice(0, -1), false],
    ['4294967296-012345abcdef', false],
    ['0-012345abcdef', false],
  ] as const) {
    expect(validLocator(locator)).toBe(valid);
    for (const busy of [true, false])
      for (let count = 0; count <= 4; count++) {
        const view = form(locator, all.slice(0, count), busy, 31, count === 2);
        const submit = view.match(/<button [^>]*type="submit"[^>]*>/)?.[0];
        expect(submit).toBeDefined();
        expect(submit?.includes('disabled=""')).toBe(busy || !valid || count === 0);
        expect(view.includes('aria-invalid="true"')).toBe(!!locator && !valid);
        expect(view.includes('id="agent-code-error"')).toBe(!!locator && !valid);
        expect(view.includes('id="agent-replace"')).toBe(count === 2);
        expect(view.includes('Clear one to choose another.')).toBe(count === 4);
        if (locator && !valid) {
          expect(view).toContain('aria-describedby="agent-code-help agent-code-error"');
          expect(view).toContain('Copy the whole code.');
        }
        if (!busy && valid && count === 0)
          expect(view).toContain('Choose at least one available tool.');
        if (!busy && valid && count > 0) expect(view).toContain('Ready to share ' + count);
      }
  }
});

it('renders the actual shared step interval for every legal start and page length', () => {
  for (let start = 1; start <= 40; start++)
    for (let n = 1; n <= Math.min(10, 41 - start); n++) {
      const end = start + n - 1;
      const steps = Array.from({ length: n }, (_, i) => ({
        number: start + i,
        title: 'Trial',
        instruction: 'Check',
        expected: 'Ready',
        critical: false,
        warning: null,
        has_media: false,
        has_check: false,
        has_link: false,
      }));
      const view = renderToStaticMarkup(
        createElement(LastAnswer, {
          answer: {
            source: { observed_at: '2026-12-25T11:00:00Z' },
            records: {
              screen: 'Procedures',
              tool: 'procedure_steps',
              procedure_id: 'PX',
              revision: '3',
              language: 'en',
              title: 'Check',
              station: 'Bench',
              total: 40,
              steps,
              next_step: end === 40 ? null : end + 1,
            },
          },
        }),
      );
      expect(view).toContain((n === 1 ? 'Step ' + start : 'Steps ' + start + '–' + end) + ' of 40');
      if (end < 40) expect(view).toContain('Next step ' + (end + 1));
      else expect(view).not.toContain('Next step');
      expect(view).toContain('Open Procedures');
      expect(view).not.toContain('Planning date');
    }
});

it('reports unknown stock units and actual shared counts across partial inventory pages', () => {
  for (let count = 0; count <= 10; count++)
    for (const total of [count, count + 1])
      for (const missing of [true, false]) {
        const items = Array.from({ length: count }, (_, i) => ({
          part_number: 'AX-' + i,
          description: 'Sample',
          part_type: 'Stock',
          on_hand: i - 2.5,
          stock_unit: missing && i === count - 1 ? null : 'FT',
        }));
        const view = renderToStaticMarkup(
          createElement(LastAnswer, {
            answer: {
              quantity_basis: 'inventory units',
              source: {
                generation_id: 'a'.repeat(64),
                policy_revision: '1',
                business_date: '2026-12-25',
                last_load: null,
                is_stale: false,
                offline: false,
              },
              records: {
                screen: 'Inventory',
                tool: 'find_inventory',
                items,
                total,
                truncated: total > count,
              },
            },
          }),
        );
        expect(view.includes('stock unit is unknown')).toBe(missing && count > 0);
        expect(view.includes('only the first')).toBe(total > count);
        if (total > count) expect(view).toContain('only the first ' + count + ' of ' + total);
        for (const row of items) expect(view).toContain(row.part_number);
        expect(view).toContain('Planning date 2026-12-25');
      }
});
