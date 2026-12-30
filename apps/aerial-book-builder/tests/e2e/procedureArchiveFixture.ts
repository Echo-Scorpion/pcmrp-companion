import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import type { ProcedureResponse } from '../../src/service/generated/types.gen';
import type { ArchiveCommand } from '../../src/service/procedureLibrary/archive';
import type { ManualReference } from '../../src/service/procedureManuals/manual';
import { leanGuideHandler } from './leanGuideFixture';

// Capture the exact staged commands without opening a file chooser or writing a ZIP.
export async function inspectArchive(page: Page) {
  type Desktop = {
    __TAURI_INTERNALS__: {
      invoke: (
        cmd: string,
        r: { method: string; params: { command: ArchiveCommand } },
      ) => Promise<unknown>;
    };
    savedArchive: ArchiveCommand[];
  };
  await page.evaluate(() => {
    const desktop = window as unknown as Desktop;
    const ipc = desktop.__TAURI_INTERNALS__,
      call = ipc.invoke.bind(ipc);
    desktop.savedArchive = [];
    ipc.invoke = async (cmd, r) => {
      if (cmd !== 'sidecar_call' || r?.method !== 'service.procedure.archive') return call(cmd, r);
      const command = r.params.command;
      desktop.savedArchive.push(command);
      if (command.action === 'begin') return { id: 'a133d701-4c9c-42d3-9d12-eb812768d910' };
      if (command.action === 'choose') return { chosen: true };
      if (command.action === 'finish') return { saved: true };
      return { ok: true };
    };
  });
  return () => page.evaluate(() => (window as unknown as Desktop).savedArchive);
}

export function publishedLibrary(source: ManualReference) {
  const seed = leanGuideHandler()('/lean/procedure', JSON.stringify({ procedure_id: 'INS-10' }))
    .data as ProcedureResponse;
  const rows = Array.from({ length: 21 }, (_, i) => {
    const procedure_id = 'WI-' + String(i + 1).padStart(3, '0');
    const manual = procedure_id === source.code;
    return {
      ...seed.selected,
      procedure_id,
      title: manual ? 'Measure clearance' : 'Inspection ' + (i + 1),
      tags: [i ? 'Outside' : 'Inside'],
      folder: i ? 'Plant / Loading' : 'Plant / Packing',
      languages: manual ? ['en'] : ['en', 'es'],
    };
  });
  const verification = { reviews: 0, holdFirst: false };
  const pages: number[] = [];
  const reads: string[] = [];
  let words: Record<string, Record<string, string>> | undefined;
  function read(path: string, raw: string) {
    const body = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: { ...data, contract: 'companion-v1', context: body.expected_context },
    });
    if (path === '/lean/procedures') {
      if (body.archive_check !== undefined) {
        if (
          body.archive_check !== 'all' ||
          body.search ||
          !body.directory ||
          body.show !== 'approved'
        )
          throw Error('A full ZIP needs an unfiltered review.');
        verification.reviews++;
        const current = createHash('sha256');
        for (const row of rows) {
          const held = verification.holdFirst && row.procedure_id === 'WI-001';
          const original = row.procedure_id === source.code;
          current.update(
            [
              row.procedure_id,
              row.revision,
              held ? '1' : '0',
              original ? 'a'.repeat(64) : '',
              original ? source.sha256 : '',
            ].join('\t') + '\n',
          );
        }
        return reply({ items: [], next_offset: null, archive_snapshot: current.digest('hex') });
      }
      const at = body.offset ?? 0;
      if (body.directory) pages.push(at);
      return reply({ items: rows.slice(at, at + 20), next_offset: at === 0 ? 20 : null });
    }
    if (path !== '/lean/procedure' && path !== '/lean/sop-word') return;
    const row = rows.find((item) => item.procedure_id === body.procedure_id);
    if (!row || row.revision !== body.revision || !body.check_library_holds)
      throw Error('Unchecked archive revision');
    const { procedure_id, revision, title, folder, tags } = row;
    if (path === '/lean/sop-word') {
      if (
        body.expected_current !== revision ||
        body.held !== false ||
        !row.languages.includes(body.language)
      )
        throw Error('Unexpected Word request');
      const data = words ? words[procedure_id]?.[body.language] : 'UEsDBA==';
      if (!data) throw Error('Missing generated Word file');
      return reply({ procedure_id, revision, language: body.language, data });
    }
    reads.push(procedure_id);
    const content = { ...seed.content, procedure_id, title, folder, tags };
    const copy = { ...seed, content, selected: row, current: row, latest: row, history: [row] };
    if (procedure_id !== source.code) return reply(copy);
    return reply({
      ...copy,
      manual: source,
      source_snapshot: 'a'.repeat(64),
      content: {
        ...content,
        steps: [{ ...content.steps[0], document_source: source }],
        translations: [],
      },
    });
  }
  if (process.env.COMPANION_TEST_ARCHIVE === '1') {
    const python = process.env.COMPANION_TEST_ARCHIVE_PYTHON;
    if (!python) throw Error('Archive integration requires a Python fixture runner.');
    const inputs = rows.map(({ procedure_id, revision }) => {
      const detail = read(
        '/lean/procedure',
        JSON.stringify({ procedure_id, revision, check_library_holds: true }),
      );
      const { content } = detail!.data as unknown as ProcedureResponse;
      return { revision, content };
    });
    reads.length = 0;
    const cwd = resolve(process.cwd(), '../../python');
    words = JSON.parse(
      execFileSync(python, ['-X', 'utf8', '-B', '-m', 'pilot_tests.archive_word_fixture'], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, PYTHONPATH: cwd, PCMRP_DATA_PATH: resolve(cwd, '../tmp/no-data') },
        input: JSON.stringify(inputs),
        maxBuffer: 12 * 1024 * 1024,
        windowsHide: true,
      }),
    );
  }
  return { read, reads, pages, verification };
}
