import { act, createElement, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import Kanban from './Kanban';
import Procedures from './Procedures';
import SkillsMatrix from './SkillsMatrix';
import { LeanGate } from './LeanShared';
import { cardScope, useLeanDraft } from './leanDrafts';
import type { LeanOwner } from './leanClient';
import { useLeanData, useLeanTask, type KanbanLink } from './leanHooks';
import { parseCardScan } from './kanbanCards';
import { UserAccessContext } from './userAccess';
import type { InventorySession } from './inventorySession';
import type { UserAccessResponse } from './generated/types.gen';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const operator: UserAccessResponse = {
  contract: 'companion-v1',
  role: 'Operator',
  context,
  permissions: {
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
  },
  systems: { enabled: ['kanban', 'procedures', 'skills'], supervised: [], revision: '2' },
};
const supervisor: UserAccessResponse = {
  ...operator,
  systems: {
    enabled: ['kanban', 'procedures', 'skills'],
    supervised: ['kanban', 'procedures', 'skills'],
    revision: '3',
  },
};

function pages(access: UserAccessResponse | null, active = true) {
  const source = { role: 'Operator', context };
  const session = {
    getSource: () => source,
    getSnapshot: () => ({ access }),
    subscribe: () => () => {},
  } as unknown as InventorySession;
  return renderToStaticMarkup(
    createElement(
      UserAccessContext.Provider,
      { value: access },
      createElement(Kanban, { active, session }),
      createElement(Procedures, { active, session }),
      createElement(SkillsMatrix, { active, session }),
    ),
  );
}

it('retains independent pilot controls and never renders the employee matrix for operators', () => {
  expect(pages(null)).not.toContain('Find cards');
  expect(pages({ ...operator, systems: undefined })).not.toContain('Find procedures');
  expect(
    pages({ ...operator, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } }),
  ).not.toContain('Scan code');
  expect(pages(supervisor, false)).toBe('');
  const staff = pages(operator);
  expect(staff).toContain('My training');
  expect(staff).not.toContain('Coverage &amp; history');
  expect(staff).not.toContain('Assign course');
  expect(
    pages({ ...operator, systems: { enabled: ['procedures'], supervised: [], revision: '3' } }),
  ).not.toContain('My training');
  expect(staff).toContain('Find cards');
  expect(staff).toContain('Find procedures');
  for (const label of ['New card', 'New procedure', 'Set target', 'Employee, skill or SOP']) {
    expect(staff).not.toContain(label);
    expect(pages(supervisor)).toContain(label);
  }
});

// Exercise real React mounts and cleanups without a browser or service connection.
function mountGate() {
  function element(name: string) {
    return Object.assign(new EventTarget(), {
      nodeType: 1,
      tagName: name.toUpperCase(),
      ownerDocument: doc,
      appendChild() {},
      insertBefore() {},
      removeChild() {},
      setAttribute() {},
      removeAttribute() {},
    });
  }
  const doc = Object.assign(new EventTarget(), {
    createElement: element,
    createTextNode: (value: string) => ({ nodeType: 3, nodeValue: value }),
  }) as unknown as Document;
  vi.stubGlobal('window', { document: doc, HTMLIFrameElement: class {} });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  return createRoot(element('div') as unknown as Element);
}

it('suspends reads, restores the exact scan on Back and clears drafts after access loss', async () => {
  const root = mountGate();
  let access: UserAccessResponse | null = supervisor;
  const session = {
    getSource: () => supervisor,
    getSnapshot: () => ({ access }),
    subscribe: () => () => {},
  } as unknown as InventorySession;
  const requests: AbortSignal[] = [];
  const read = (_owner: LeanOwner, _body: object, signal: AbortSignal) => {
    requests.push(signal);
    return new Promise<null>((resolve) =>
      signal.addEventListener('abort', () => resolve(null), { once: true }),
    );
  };
  const state: { scan?: KanbanLink; type?: (value: KanbanLink) => void } = {};
  function Probe({ owner }: { owner: LeanOwner }) {
    const [scan, type] = useLeanDraft<KanbanLink>(['page'], {});
    useLeanData(owner, read, {});
    useLayoutEffect(() => {
      state.scan = scan;
      state.type = type;
    });
    return null;
  }
  async function visit(active: boolean, partNumber?: string) {
    await act(async () =>
      root.render(
        createElement(
          UserAccessContext.Provider,
          { value: access },
          createElement(LeanGate, {
            active,
            session,
            system: 'kanban',
            scope: cardScope({ partNumber }),
            children: (owner) => createElement(Probe, { owner }),
          }),
        ),
      ),
    );
  }
  try {
    await visit(true, 'CLIP');
    await act(async () => state.type!(parseCardScan('KB/BIN-24/2')!));
    await visit(false);
    expect(requests).toHaveLength(1);
    expect(requests[0].aborted).toBe(true);
    access = { ...supervisor, systems: { ...supervisor.systems!, revision: '4' } };
    await visit(true, 'OTHER');
    expect(state.scan).toEqual({});
    await visit(true, 'CLIP');
    expect(state.scan).toEqual({ cardId: 'BIN-24', cardVersion: '2' });
    expect(requests).toHaveLength(3);
    access = null;
    await visit(false);
    access = supervisor;
    await visit(true, 'CLIP');
    expect(state.scan).toEqual({});
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('keeps an interrupted save above every visit until the original receipt settles its own draft', async () => {
  const root = mountGate();
  const session = {
    getSource: () => supervisor,
    getSnapshot: () => ({ access: supervisor }),
    subscribe: () => () => {},
  } as unknown as InventorySession;
  const receipt = {
    contract: 'companion-v1',
    context,
    outcome: 'recorded',
    revision: '1',
    reference: 'R-1',
  } as const;
  let attempts = 0;
  const send = vi.fn(async (_owner: LeanOwner, _body: string, _id: string, signal: AbortSignal) => {
    if (++attempts === 1) {
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      signal.throwIfAborted();
    }
    return receipt;
  });
  let current!: LeanOwner;
  let form!: { answer: string; change: (value: string) => void; save: () => void } | null;
  function Probe({ owner }: { owner: LeanOwner }) {
    const [answer, change, discard] = useLeanDraft(['answer'], '');
    const task = useLeanTask();
    useLayoutEffect(() => {
      current = owner;
      const body = JSON.stringify({
        expected_context: context,
        procedure_id: 'P',
        revision: '1',
        expected_current: '1',
        language: 'en',
        action: 'run',
        answers: [{ step: 1, value: answer }],
      });
      form = {
        answer,
        change,
        save: () => {
          void task.run((signal) =>
            owner.commands.submit(owner, 'record-procedure', body, signal, send, discard),
          );
        },
      };
      return () => {
        form = null;
      };
    });
    return null;
  }
  async function visit(
    active: boolean,
    scope: string,
    access: UserAccessResponse | null = supervisor,
  ) {
    await act(async () =>
      root.render(
        createElement(
          UserAccessContext.Provider,
          { value: access },
          createElement(LeanGate, {
            active,
            scope,
            session,
            system: 'procedures',
            children: (owner) => createElement(Probe, { owner }),
          }),
        ),
      ),
    );
  }
  try {
    await visit(true, 'other');
    await act(async () => form!.change('untouched'));
    await visit(true, 'original');
    await act(async () => form!.change('pass'));
    await act(async () => {
      form!.save();
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    });
    await visit(false, '');
    expect(current.commands.snapshot()?.status).toBe('unconfirmed');
    await visit(true, 'other');
    expect(form).toBeNull();
    await visit(true, 'original');
    expect(form).toBeNull();
    expect(send).toHaveBeenCalledOnce();
    await act(async () => {
      await current.commands.retry(current, new AbortController().signal);
    });
    expect(send.mock.calls[1].slice(1, 3)).toEqual(send.mock.calls[0].slice(1, 3));
    expect(current.commands.snapshot()?.status).toBe('verified');
    await act(async () => current.commands.clear());
    expect(form!.answer).toBe('');
    await visit(true, 'other');
    expect(form!.answer).toBe('untouched');
    await visit(false, '', null);
    await visit(true, 'other');
    expect(form!.answer).toBe('');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
