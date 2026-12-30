import type { Page } from '@playwright/test';
import { installDocumentLessonFixture } from './guideDocumentsFixture';

export async function linkLessonFixture(page: Page, { practice = true, extraFiles = 0 } = {}) {
  await installDocumentLessonFixture(page);
  await page.addInitScript(
    ({ practice, extraFiles }) => {
      if (window !== window.top) return;
      window.addEventListener(
        'DOMContentLoaded',
        () => {
          type Request = {
            method: string;
            params: {
              command: { action: string; id?: string; folders?: string[]; item?: { name: string } };
            };
          };
          const desktop = window as unknown as {
            __TAURI_INTERNALS__: { invoke: (cmd: string, req: Request) => Promise<unknown> };
            libraryOpens: string[];
            libraryPaths: string[];
            pauseLibrary?: boolean;
            resumeLibrary?: () => void;
            denyLibrary?: boolean;
          };
          const ipc = desktop.__TAURI_INTERNALS__,
            call = ipc.invoke.bind(ipc);
          desktop.libraryOpens = [];
          desktop.libraryPaths = [];
          const linked = {
            id: '94572416-f708-4284-9362-98a2d724b1c7',
            parent: 'Training company',
            name: 'Production engineering',
          };
          const file = (name: string, folder = false) => ({
            name,
            folder,
            bytes: folder ? 0 : 64215,
            modified: 1797085200000,
            onlineOnly: name.endsWith('.docx'),
            version: 'abc',
          });
          let attached = false;
          ipc.invoke = async (cmd, req) => {
            if (cmd !== 'sidecar_call' || req?.method !== 'service.document-library')
              return call(cmd, req);
            const { action, id, folders, item } = req.params.command;
            if (desktop.denyLibrary) throw 'library-denied';
            if (action === 'list') return { links: attached ? [linked] : [], practice };
            if (action === 'link') {
              attached = true;
              return { linked };
            }
            if (!attached || id !== linked.id) throw 'library-denied';
            if (action === 'unlink') {
              attached = false;
              return { removed: true };
            }
            if (action === 'search') {
              if (desktop.pauseLibrary)
                await new Promise<void>((resolve) => {
                  desktop.resumeLibrary = resolve;
                });
              const hits = [
                { ...file('Handover notes.txt'), folders: [] },
                { ...file('Fixtures', true), folders: [] },
                { ...file('Weld checklist.xlsx'), folders: ['Fixtures'] },
                { ...file('Weld jig instructions.docx'), folders: ['Fixtures'] },
                { ...file('Press 2', true), folders: ['Fixtures'] },
                { ...file('Weld checklist.xlsx'), folders: ['Fixtures', 'Press 2'] },
                { ...file('Press 2 notes.txt'), folders: ['Fixtures', 'Press 2'] },
              ];
              return {
                items: hits.filter((hit) => folders?.every((part, i) => part === hit.folders[i])),
                scannedFolders: 3 - (folders?.length ?? 0),
                limited: false,
                skipped: 0,
              };
            }
            if (action === 'browse' && folders?.at(-1) === 'Press 2')
              return {
                items: [file('Weld checklist.xlsx'), file('Press 2 notes.txt')],
                limited: false,
                skipped: 0,
              };
            if (action === 'browse')
              return {
                items: folders?.length
                  ? [
                      file('Weld checklist.xlsx'),
                      file('Weld jig instructions.docx'),
                      file('Dated tooling list.xlsx'),
                      file('Original.xlsm'),
                    ]
                  : [
                      file('Fixtures', true),
                      file('Handover notes.txt'),
                      ...Array.from({ length: extraFiles }, (_, i) =>
                        file('Record ' + (i + 1) + '.txt'),
                      ),
                    ],
                limited: false,
                skipped: 0,
              };
            if (action === 'open') {
              desktop.libraryOpens.push(item!.name);
              desktop.libraryPaths.push([...(folders ?? []), item!.name].join('/'));
              return { launched: true };
            }
            if (action === 'preview' && item?.name === 'Dated tooling list.xlsx')
              throw 'library-changed';
            if (action === 'preview' && item?.name?.endsWith('docx'))
              return {
                kind: 'office',
                sections: [{ title: 'Document', rows: [['Align the top edge of the plate.']] }],
                truncated: false,
              };
            if (action === 'preview' && item?.name?.endsWith('txt'))
              return { kind: 'text', text: 'Check the weld fixtures.', truncated: false };
            if (action === 'preview' && folders?.at(-1) === 'Press 2')
              return {
                kind: 'office',
                sections: [{ title: 'Fixture log', rows: [['PL-208', 'Press 2']] }],
                truncated: false,
              };
            if (action === 'preview')
              return {
                kind: 'office',
                sections: [
                  {
                    title: 'Fixture log',
                    rows: [
                      ['Fixture', 'Location', 'Last check'],
                      ['PL-001', 'Station 4', 'Dec 10'],
                      ['PL-002', 'Station 5', 'Dec 12'],
                    ],
                  },
                  {
                    title: 'Replacements',
                    rows: [
                      ['Part', 'Qty'],
                      ['001510', '3'],
                    ],
                  },
                ],
                truncated: false,
              };
            throw 'Unexpected request';
          };
        },
        { once: true },
      );
    },
    { practice, extraFiles },
  );
}
