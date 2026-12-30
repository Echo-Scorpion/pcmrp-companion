import type { Page } from '@playwright/test';

export type Command =
  | { action: 'language_status' }
  | { action: 'get_languages'; id: string; consent: true }
  | { action: 'availability'; source: string; target: string }
  | { action: 'translate'; id: string; source: string; target: string; texts: string[] }
  | { action: 'cancel'; id: string };
export type DesktopTranslation = (command: Command, expected: unknown) => Promise<unknown>;

export async function routeDesktopTranslation(page: Page) {
  await page.evaluate(() => {
    // Route only translation calls to the isolated fixture before the editor mounts.
    Object.defineProperty(window, 'Translator', {
      configurable: true,
      value: {
        availability: async () => 'downloadable',
        create: () => {
          throw Error('A download was attempted');
        },
      },
    });
    const desktop = window as unknown as {
      __translationFixture: DesktopTranslation;
      __TAURI_INTERNALS__: {
        invoke: (
          cmd: string,
          req: { method: string; params: { command: Command; expected_context: unknown } },
        ) => Promise<unknown>;
      };
    };
    const api = desktop.__TAURI_INTERNALS__;
    const invoke = api.invoke.bind(api);
    api.invoke = (cmd, req) =>
      cmd === 'sidecar_call' && req?.method === 'service.procedure.translate'
        ? desktop.__translationFixture(req.params.command, req.params.expected_context)
        : invoke(cmd, req);
  });
}
