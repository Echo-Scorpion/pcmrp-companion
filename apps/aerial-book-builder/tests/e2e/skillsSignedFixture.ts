import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { expect, type Page } from '@playwright/test';
import type { ServiceContext } from '../../src/service/generated/types.gen';

type Actor = 'operator' | 'peer' | 'supervisor';
type Reply = { status: number; data: Record<string, unknown> };

// The browser keeps the repository's synthetic native host. Send just the Skills and
// procedure calls over stdin to the same signed service fixture as the Python suite.
export async function skillsSignedFixture(python: string) {
  const root = resolve(process.cwd(), '../..');
  const cwd = resolve(root, 'python');
  const service = spawn(
    python,
    [
      '-u',
      '-m',
      'pytest',
      '-s',
      '-q',
      '--tb=short',
      '--basetemp=' + resolve(root, 'tmp', 'skills-walkthrough-' + Date.now()),
      'pilot_tests/skills_walkthrough.py',
    ],
    {
      cwd,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONPATH: cwd,
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONIOENCODING: 'utf-8',
        PCMRP_DATA_PATH: resolve(root, 'tmp', 'skills-no-operational-data'),
      },
    },
  );
  let log = '';
  let failure: Error | undefined;
  const requests: { accept: (response: unknown) => void; reject: (reason: Error) => void }[] = [];
  const closed = new Promise<number | null>((done) => {
    service.on('error', (err) => {
      failure = err;
    });
    service.on('close', (code) => {
      failure ??= new Error('The synthetic Skills service stopped. ' + log.slice(-3000));
      for (const pending of requests) pending.reject(failure);
      done(code);
    });
  });
  service.stderr.on('data', (s) => {
    log += s.toString();
  });
  createInterface({ input: service.stdout }).on('line', (line) => {
    const prefix = 'SKILLS_FIXTURE ';
    if (!line.startsWith(prefix)) {
      log += line + '\n';
      return;
    }
    requests.shift()!.accept(JSON.parse(line.slice(prefix.length)));
  });
  function next<T>(request?: object) {
    return new Promise<T>((done, reject) => {
      if (failure) return reject(failure);
      requests.push({ accept: (data) => done(data as T), reject });
      if (request) service.stdin.write(JSON.stringify(request) + '\n');
    });
  }
  const accounts = await next<Record<Actor, ServiceContext>>();
  return {
    async attach(page: Page, actor: Actor, layout: 'side' | 'top') {
      const context = accounts[actor];
      await page.exposeFunction(
        '__leanService',
        async (path: string, body: string, command?: string) => {
          const reply = await next<Reply>({ actor, path, body, command });
          if (actor !== 'supervisor' && path.startsWith('/lean/skills-')) {
            const data = JSON.stringify(reply.data);
            expect(data).not.toContain('"correct"');
            expect(data).not.toContain(actor === 'operator' ? 'Robin Lake' : 'Jules Vale');
          }
          return reply;
        },
      );
      await page.addInitScript(
        ({ context, layout, accounts }) => {
          window.__serviceContext = context;
          window.__personalSettings = { default_menu: layout, menu_revision: '1' };
          window.__pilotSettings = {
            revision: '1',
            settings: (['skills', 'procedures'] as const).map((system) => ({
              system,
              mode: 'pilot',
              revision: '1',
              members: Object.values(accounts).map((account) => account.actor_sid),
              supervisors: [accounts.supervisor.actor_sid],
              changed_by: accounts.supervisor.actor_sid,
              changed_at: '2026-12-24T12:00:00Z',
            })),
          };
          window.__leanPrintedSheets = [];
          window.print = () => {
            const sheets = [...document.querySelectorAll('.lean-paper .skills-slip')];
            window.__leanPrintedSheets!.push(sheets.map((slip) => slip.textContent ?? ''));
          };
        },
        { context, layout, accounts },
      );
    },
    revoke: () => next({ revoke: true }),
    async close() {
      service.stdin.end();
      const code = await closed;
      expect(code, log.slice(-3000)).toBe(0);
      expect(log).toContain('1 passed');
    },
  };
}
