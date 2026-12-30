import { act, createElement as h, useLayoutEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ControlledAccess } from './ControlledAccess';
import { ControlledVisit, type ControlledDesk } from './ControlledVisit';
import { openPrintSheet, useControlledLoad, useControlledTask } from './useControlledTask';
import { UserAccessContext } from './userAccess';
import { WorkspaceVisitContext } from './workspaceVisit';
import {
  selectedRecord,
  type ControlledClient,
  type ControlledSystem,
  type WorkSelection,
} from './controlledClient';
import { selectionFor } from './controlledModel';
import type { CompanyLink } from './companyLinks';
import type { ControlledDetail, UserAccessResponse } from './generated/types.gen';
import type { InventorySession } from './inventorySession';

// Exercise the real React Activity, session subscription and keyed editor in
// Node. Only the gate's loading notice needs an element.
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const document = {
    nodeType: 9,
    addEventListener: vi.fn(),
    createElement: () => ({ nodeType: 1, setAttribute: vi.fn(), removeAttribute: vi.fn() }),
  };
  vi.stubGlobal('window', { document, HTMLIFrameElement: class {} });
  root = createRoot({
    nodeType: 1,
    tagName: 'DIV',
    ownerDocument: document,
    addEventListener: vi.fn(),
    appendChild: vi.fn(),
    removeChild: vi.fn(),
  } as unknown as HTMLElement);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const target = { job: 'WO-15', serial: '23', operation: '1 · Finish' };
const issue = { link_id: 'ab52018c-3817-4b07-823a-01077da81d0f', version: '1' };
function link(initialSelection: WorkSelection, page: ControlledSystem = 'forms'): CompanyLink {
  return { from: 'dispatch', target: { page, target, initialSelection } };
}

function workspace(system: ControlledSystem = 'forms', readDetail?: ControlledClient['read']) {
  const access = {
    context,
    role: 'Operator',
    permissions: { edit_bom_drafts: true },
    systems: { enabled: ['dispatch', system], supervised: [system], revision: '1' },
  } as UserAccessResponse;
  const source = { context, role: access.role, generation_id: 'a'.repeat(64) };
  const listeners = new Set<() => void>();
  const refreshAccess = vi.fn(async () => {});
  let state = { online: true, blocked: false, access: access as UserAccessResponse | null };
  const newSession = () =>
    ({
      getActorSid: () => source.context.actor_sid,
      getSnapshot: () => state,
      getSource: () => source,
      refreshAccess,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }) as unknown as InventorySession;
  let session = newSession();
  const read = vi.fn(
    async (selection: WorkSelection | undefined, _signal: AbortSignal) =>
      selection ?? { revision: '1' },
  );
  let visible = false;
  let panel: {
    desk: ControlledDesk;
    answer: string;
    edit: (value: string) => void;
    selection?: WorkSelection;
    status?: string;
    retry: () => void;
    error?: string;
    task: ReturnType<typeof useControlledTask>;
  };
  function Editor({ desk }: { desk: ControlledDesk }) {
    const [answer, setAnswer] = useState('');
    const [record] = useState(() =>
      readDetail ? selectedRecord({ read: readDetail }, desk.initialSelection!) : undefined,
    );
    const { data, error, retry } = useControlledLoad(async (signal) => {
      if (record) {
        const detail = await record(signal);
        return { selection: selectionFor(detail), status: detail.publication.status };
      }
      return { selection: await read(desk.initialSelection, signal), status: undefined };
    });
    const task = useControlledTask();
    useLayoutEffect(() => {
      visible = true;
      panel = {
        desk,
        answer,
        task,
        selection: data?.selection,
        status: data?.status,
        retry,
        error,
        edit: (value) => {
          setAnswer(value);
          desk.setDirty(true);
        },
      };
      return () => {
        visible = false;
      };
    });
    return null;
  }
  async function render(active: boolean, company?: CompanyLink) {
    const destination = company?.target.page === system ? company.target : {};
    await act(async () =>
      root.render(
        h(
          UserAccessContext.Provider,
          { value: state.access },
          h(
            WorkspaceVisitContext.Provider,
            { value: { company } },
            h(ControlledAccess, {
              active,
              session,
              system,
              children: () =>
                h(ControlledVisit, {
                  ...destination,
                  system,
                  active,
                  children: (desk) => h(Editor, { desk }),
                }),
            }),
          ),
        ),
      ),
    );
  }
  return {
    access,
    source,
    render,
    read,
    refreshAccess,
    replaceSession() {
      session = newSession();
    },
    get panel() {
      return panel;
    },
    get visible() {
      return visible;
    },
    async update(change: Partial<typeof state>) {
      await act(async () => {
        state = { ...state, ...change };
        for (const listener of listeners) listener();
      });
    },
  };
}

it('keeps unsent responses and exact evidence on menu visits and Back, and defers new links', async () => {
  const app = workspace();
  const original = link(issue);
  await app.render(true, original);
  await act(async () => app.panel.edit('12.35 mm'));
  await app.render(false);
  expect(app.visible).toBe(false);
  await app.render(true);
  expect(app.panel.answer).toBe('12.35 mm');
  expect(app.panel.desk.target).toEqual(target);
  await app.render(false);
  await app.render(true, original);
  expect(app.panel.desk.pending).toBeUndefined();
  expect(app.panel.selection).toEqual(issue);
  await app.render(true, link({ ...issue, version: '2' }));
  expect(app.panel.desk.pending?.label).toContain('response 2');
  await act(async () => app.panel.desk.pending!.stay());
  expect(app.panel.desk.pending).toBeUndefined();
  expect(app.panel.answer).toBe('12.35 mm');
  expect(app.panel.selection).toEqual(issue);
  expect(app.read).toHaveBeenCalledTimes(3);
  await app.render(true, link({ ...issue, version: '2' }));
  await act(async () => app.panel.desk.pending!.open());
  expect(app.panel.selection).toEqual({ ...issue, version: '2' });
  expect(app.panel.answer).toBe('');
  expect(app.panel.desk.dirty).toBe(false);
});

it('retains a specific revision and honors a new explicit document link', async () => {
  const app = workspace('documents');
  const first = { code: 'DWG-4', revision: '3' };
  const second = { ...first, revision: '4' };
  await app.render(true, link(first, 'documents'));
  await app.render(false);
  await app.render(true);
  expect(app.panel.selection).toEqual(first);
  expect(app.read).toHaveBeenCalledTimes(2);
  await app.render(true, link(second, 'documents'));
  expect(app.panel.selection).toEqual(second);
  expect(app.read).toHaveBeenCalledTimes(3);
});

it.each(['withdrawn', 'superseded'] as const)(
  'checks an open drawing before showing its %s status on return',
  async (status) => {
    const first = { code: 'DWG-4', revision: '3' };
    const current = {
      publication: { ...first, status: 'current' },
      definition: {},
    } as ControlledDetail;
    let finish!: (detail: ControlledDetail) => void;
    const read = vi
      .fn<ControlledClient['read']>()
      .mockResolvedValueOnce(current)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    const app = workspace('documents', read);
    await app.render(true, link({ code: first.code }, 'documents'));
    expect(app.panel.status).toBe('current');
    await app.render(false);
    expect(read).toHaveBeenCalledOnce();
    await app.render(true);
    expect(read.mock.calls[1][0]).toEqual(first);
    expect(app.panel.status).toBeUndefined();
    expect(app.panel.selection).toBeUndefined();
    await act(async () => finish({ ...current, publication: { ...current.publication, status } }));
    expect(app.panel.status).toBe(status);
    expect(app.panel.selection).toEqual(first);
  },
);

it('waits for the current grants before resuming and never starts a read after revocation', async () => {
  const app = workspace();
  await app.render(true, link(issue));
  await act(async () => app.panel.edit('Private entry'));
  await app.render(false);
  let finish!: () => void;
  app.refreshAccess.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await app.render(true);
  expect(app.refreshAccess).toHaveBeenCalledOnce();
  expect(app.visible).toBe(false);
  expect(app.read).toHaveBeenCalledOnce();
  await app.update({ access: null });
  await act(async () => finish());
  expect(app.visible).toBe(false);
  expect(app.read).toHaveBeenCalledOnce();
});

it('hides stale evidence after a failed recheck and allows a read retry without replacing edits', async () => {
  const app = workspace();
  await app.render(true, link(issue));
  await act(async () => app.panel.edit('10.5 mm'));
  await app.render(false);
  app.read.mockRejectedValueOnce(new Error('offline'));
  await app.render(true);
  expect(app.panel.error).toBeTruthy();
  expect(app.panel.selection).toBeUndefined();
  await act(async () => app.panel.retry());
  expect(app.panel.selection).toEqual(issue);
  expect(app.panel.answer).toBe('10.5 mm');
});

it.each(['generation', 'employee'])(
  'ignores a slow recheck that outlives the %s',
  async (owner) => {
    const app = workspace();
    await app.render(true, link(issue));
    await act(async () => app.panel.edit('Private entry'));
    await app.render(false);
    let finish!: (selection: WorkSelection) => void;
    app.read.mockImplementationOnce(
      () =>
        new Promise<WorkSelection>((resolve) => {
          finish = resolve;
        }),
    );
    await app.render(true);
    expect(app.panel.selection).toBeUndefined();
    if (owner === 'generation') app.source.generation_id = 'b'.repeat(64);
    else app.access.context = app.source.context = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
    await app.update({});
    expect(app.read.mock.calls[1][1].aborted).toBe(true);
    await act(async () => finish(issue));
    expect(app.panel.answer).toBe('');
    expect(app.panel.selection).toEqual({ revision: '1' });
  },
);

it('retains the editor across equivalent access polls and clears it for a replacement session', async () => {
  const app = workspace();
  await app.render(true, link(issue));
  await act(async () => app.panel.edit('12.35 mm'));
  await app.render(false);
  await app.update({
    access: {
      ...app.access,
      systems: { ...app.access.systems!, enabled: ['forms', 'dispatch'], revision: '2' },
    },
  });
  await app.render(true);
  expect(app.panel.answer).toBe('12.35 mm');
  app.replaceSession();
  await app.render(true);
  expect(app.panel.answer).toBe('');
});

it.each([
  'offline',
  'blocked',
  'revoked',
  'stale provider',
  'disabled',
  'supervisor',
  'permission',
  'actor',
  'instance',
  'generation',
])('drops hidden answers and selection after %s even if the old access returns', async (loss) => {
  const app = workspace();
  await app.render(true, link(issue));
  await act(async () => app.panel.edit('Private answer'));
  await app.render(false);
  const { access, source } = app;
  if (loss === 'offline') await app.update({ online: false });
  if (loss === 'blocked') await app.update({ blocked: true });
  if (loss === 'revoked') await app.update({ access: null });
  if (loss === 'stale provider')
    await app.update({ access: { ...access, systems: { ...access.systems!, enabled: [] } } });
  if (loss === 'disabled') access.systems!.enabled = [];
  if (loss === 'supervisor') access.systems!.supervised = [];
  if (loss === 'permission') access.permissions.edit_bom_drafts = false;
  if (loss === 'actor')
    access.context = source.context = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
  if (loss === 'instance')
    access.context = source.context = {
      ...context,
      instance_id: '22222222-2222-4222-8222-222222222222',
    };
  if (loss === 'generation') source.generation_id = 'b'.repeat(64);
  await app.update({});
  expect(app.read).toHaveBeenCalledOnce();
  access.context = source.context = context;
  source.generation_id = 'a'.repeat(64);
  access.systems!.enabled = ['dispatch', 'forms'];
  access.systems!.supervised = ['forms'];
  access.permissions.edit_bom_drafts = true;
  await app.update({ online: true, blocked: false, access });
  await app.render(true);
  expect(app.panel.answer).toBe('');
  expect(app.panel.desk.target).toBeUndefined();
  expect(app.panel.desk.dirty).toBe(false);
});

it('resumes an interrupted read and ignores a late response from the prior visit', async () => {
  const app = workspace();
  let finish!: (selection: WorkSelection) => void;
  app.read.mockImplementationOnce(
    () =>
      new Promise<WorkSelection>((resolve) => {
        finish = resolve;
      }),
  );
  await app.render(true, link(issue));
  await app.render(false);
  expect(app.read.mock.calls[0][1].aborted).toBe(true);
  expect(app.read).toHaveBeenCalledOnce();
  await app.render(true);
  expect(app.read).toHaveBeenCalledTimes(2);
  await act(async () => finish({ ...issue, version: '9' }));
  expect(app.panel.selection).toEqual(issue);
});

it('detaches the print sheet on hide before the pending preparation settles', async () => {
  const app = workspace('documents');
  await app.render(true);
  const sheet = { setAttribute: vi.fn(), remove: vi.fn() };
  const append = vi.fn();
  vi.stubGlobal('document', { createElement: () => sheet, body: { append } });
  const clear = vi.fn();
  let finish!: () => void;
  await act(async () => {
    void app.panel.task.run(async (signal) => {
      const paper = openPrintSheet(signal, clear);
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      if (!signal.aborted) paper.close();
    });
  });
  expect(append).toHaveBeenCalledWith(sheet);
  await app.render(false);
  expect(sheet.remove).toHaveBeenCalledOnce();
  expect(clear).toHaveBeenCalledOnce();
  await act(async () => finish());
  expect(clear).toHaveBeenCalledOnce();
});

it('aborts work on hide, refuses new background work and does not replay a submission', async () => {
  const app = workspace();
  await app.render(true, link(issue));
  const run = app.panel.task.run;
  let signal!: AbortSignal;
  let finish!: () => void;
  const submit = vi.fn(async (request: AbortSignal) => {
    signal = request;
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    request.throwIfAborted();
  });
  await act(async () => {
    void run(submit);
  });
  expect(app.panel.task.busy).toBe(true);
  await app.render(false);
  expect(signal.aborted).toBe(true);
  await run(submit);
  await app.render(true);
  expect(app.panel.task.busy).toBe(false);
  await act(async () => finish());
  expect(submit).toHaveBeenCalledOnce();
  expect(app.panel.task.error).toBe('');
});
