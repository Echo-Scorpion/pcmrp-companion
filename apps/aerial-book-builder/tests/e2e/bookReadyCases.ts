import { expect, test, type Page } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';

type FileOutcome = 'completed' | 'failed' | 'different-generation';

export async function holdOriginals(page: Page) {
  await page.evaluate(() => {
    const harness = window as unknown as {
      __finishBookFiles: (outcome: FileOutcome) => void;
      __TAURI_INTERNALS__: {
        invoke(
          command: string,
          args: { params?: { path: string; body: string } },
        ): Promise<{ bodyBase64: string }>;
      };
    };
    let held: string | null = null;
    let state: 'running' | FileOutcome = 'running';
    let finish: () => void;
    const released = new Promise<void>((resolve) => {
      finish = resolve;
    });
    harness.__finishBookFiles = (outcome) => {
      state = outcome;
      finish();
    };
    const original = harness.__TAURI_INTERNALS__.invoke;
    harness.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const result = await original(command, args);
      const params = args?.params;
      if (params?.path !== '/books/prepare' && params?.path !== '/books/job-status') return result;
      const response = JSON.parse(atob(result.bodyBase64));
      if (params.path === '/books/prepare' && !held) held = response.job_id;
      if (response.job_id !== held) return result;
      const body = JSON.parse(params.body);
      if (body.wait_for === 'completion') await released;
      if (state === 'completed') return result;
      if (state === 'different-generation') {
        response.generation_id = 'f'.repeat(64);
        return { ...result, bodyBase64: btoa(JSON.stringify(response)) };
      }
      if (params.path === '/books/job-status' && body.wait_for && state === 'running') {
        response.planned_components = response.reviewed.components;
      }
      response.state = params.path === '/books/prepare' ? 'queued' : state;
      response.state_revision = response.state === 'queued' ? '1' : state === 'running' ? '2' : '3';
      response.error = state === 'failed' ? 'preparation_failed' : null;
      response.reviewed = null;
      return { ...result, bodyBase64: btoa(JSON.stringify(response)) };
    };
  });
}

export function finishBookFiles(page: Page, outcome: FileOutcome) {
  return page.evaluate((result) => {
    (window as unknown as { __finishBookFiles: (value: typeof result) => void }).__finishBookFiles(
      result,
    );
  }, outcome);
}

export function bookReadyCases(openAdmin: (page: Page) => Promise<void>) {
  for (const guard of ['accept', 'native-busy', 'stale', 'unsupported', 'uncertain'] as const) {
    test(`warm Book admission resolves the current order selection with ${guard} response @unattended`, async ({
      page,
    }, info) => {
      await openAdmin(page);
      await openServiceWorkflow(page, 'Book Builder');
      await page.getByLabel('Select Sales Order SO1', { exact: true }).check();
      await expect(page.getByRole('region', { name: 'Book components' })).toContainText(
        'Welded frame',
      );
      await page.evaluate((outcome) => {
        const driver = window as unknown as {
          __guardedBookTrace: string[];
          __TAURI_INTERNALS__: {
            invoke(
              command: string,
              args: { params?: { path?: string; body: string } },
            ): Promise<unknown>;
          };
        };
        const trace: string[] = (driver.__guardedBookTrace = []);
        const rows = '[aria-label="Reviewed units"] [aria-label="Book components"] tbody';
        const previous = document.querySelector(rows);
        const pick = document.querySelector('[aria-label="Select Sales Order SO2"]');
        if (!previous || !pick) throw new Error('Initial Book rows or second order missing');
        pick.addEventListener('click', () => performance.mark('warm-pick'), {
          once: true,
          capture: true,
        });
        const observer = new MutationObserver(() => {
          if (
            previous.isConnected ||
            !document.querySelector(rows)?.textContent?.includes('Welded frame')
          )
            return;
          observer.disconnect();
          requestAnimationFrame(() =>
            requestAnimationFrame(() => performance.mark('warm-painted')),
          );
        });
        observer.observe(document.body, { childList: true, subtree: true });
        const original = driver.__TAURI_INTERNALS__.invoke;
        driver.__TAURI_INTERNALS__.invoke = async (command, args) => {
          const params = args.params;
          if (params?.path === '/books/prepare') {
            const selection = JSON.parse(params.body);
            trace.push(selection.check_current_library ? 'guarded' : 'fresh');
            performance.mark(selection.check_current_library ? 'warm-guard' : 'warm-refreshed');
            if (
              selection.check_current_library &&
              outcome === 'native-busy' &&
              trace.length === 1
            ) {
              if (!Object.keys(localStorage).some((key) => key.includes(':book-command:')))
                throw new Error('Expected a journaled Book before dispatch.');
              return Promise.reject('Native service capacity occupied');
            }
            if (
              selection.check_current_library &&
              outcome !== 'accept' &&
              outcome !== 'native-busy'
            ) {
              if (outcome === 'uncertain') throw new Error('Response lost');
              return {
                status: outcome === 'stale' ? 409 : 422,
                headers: {},
                bodyBase64: btoa(
                  JSON.stringify(
                    outcome === 'stale' ? { reason: 'stale_basis' } : { error: 'invalid' },
                  ),
                ),
              };
            }
          } else if (params?.path === '/inventory/query' || params?.path === '/library/status') {
            trace.push(params.path);
          }
          return original(command, args);
        };
      }, guard);
      await page.getByLabel('Select Sales Order SO2', { exact: true }).check();
      if (guard === 'uncertain') {
        await expect(page.getByRole('alert')).toBeVisible();
      } else {
        await expect(page.getByRole('region', { name: 'Reviewed units' })).toBeVisible();
      }
      const trace = () =>
        page.evaluate(
          () => (window as unknown as { __guardedBookTrace: string[] }).__guardedBookTrace,
        );
      if (guard === 'stale' || guard === 'unsupported') {
        await expect
          .poll(trace)
          .toEqual(['guarded', '/inventory/query', '/library/status', 'fresh']);
      } else if (guard === 'native-busy') {
        await expect.poll(trace).toEqual(['guarded', 'guarded']);
      } else {
        await expect.poll(trace).toEqual(['guarded']);
      }
      if (guard !== 'uncertain') {
        await expect(page.getByRole('region', { name: 'Book components' })).toContainText(
          'Welded frame',
        );
        await expect
          .poll(() => page.evaluate(() => performance.getEntriesByName('warm-painted').length))
          .toBe(1);
        if (guard === 'native-busy') {
          await expect(page.getByText(/Unconfirmed review/)).toHaveCount(0);
          await expect(page.getByRole('alert')).toHaveCount(0);
          const retained = await page.evaluate(() =>
            Object.keys(localStorage).filter((key) => key.includes(':book-command:')),
          );
          expect(retained).toEqual([]);
        }
        const timings = await page.evaluate(() => {
          const mark = (name: string) => performance.getEntriesByName(name)[0]?.startTime;
          const start = mark('warm-pick');
          return {
            clickToAdmissionMs: Math.round(mark('warm-guard') - start),
            clickToReviewedPaintMs: Math.round(mark('warm-painted') - start),
          };
        });
        await info.attach('warm-book-timing', {
          body: JSON.stringify({ guard, timings }),
          contentType: 'application/json',
        });
        console.log('Warm Book fixture', guard, timings);
      }
    });
  }

  test('Book keeps a visible sub-BOM read-only until its saved page arrives @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await openServiceWorkflow(page, 'Book Builder');
    await holdOriginals(page);
    await page.evaluate(() => {
      const harness = window as unknown as {
        __releaseSavedSubBom: () => void;
        __TAURI_INTERNALS__: {
          invoke(
            command: string,
            args: { params?: { path: string; body: string } },
          ): Promise<unknown>;
        };
      };
      const gate = new Promise<void>((release) => {
        harness.__releaseSavedSubBom = release;
      });
      const original = harness.__TAURI_INTERNALS__.invoke;
      harness.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (args?.params?.path === '/books/job-status') {
          const body = JSON.parse(args.params.body);
          if (!body.wait_for && body.components?.path?.length) await gate;
        }
        return original(command, args);
      };
    });
    await page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }).check();
    await expect(page.getByRole('region', { name: 'Planned units' })).toContainText('Cut bracket');
    await finishBookFiles(page, 'completed');
    const reviewed = page.getByRole('region', { name: 'Reviewed units' });
    await expect(reviewed).toContainText('Cut bracket');
    const edit = reviewed.getByRole('button', { name: 'Change type for FAB-001', exact: true });
    await expect(edit).toBeDisabled();
    await page.evaluate(() =>
      (window as unknown as { __releaseSavedSubBom: () => void }).__releaseSavedSubBom(),
    );
    await expect(edit).toBeEnabled();
  });

  test('Book allows read-only sub-BOM browsing before print readiness and preserves the tree @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await openServiceWorkflow(page, 'Book Builder');
    await holdOriginals(page);
    await page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }).check();
    const planned = page.getByRole('region', { name: 'Planned units' });
    await expect(planned).toContainText('Cut bracket');
    const branch = page.getByRole('button', { name: /components of ASSY-FRAME/ });
    await branch.click();
    await expect(planned).not.toContainText('Cut bracket');
    await branch.evaluate((node) => {
      node.dataset.browseIdentity = 'preserve';
    });
    await expect(page.getByRole('button', { name: 'Build PDF' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Print', exact: true })).toHaveCount(0);
    await expect(page.getByLabel('I accept these warnings')).toHaveCount(0);
    await expect(planned.getByRole('button', { name: /Change type/ })).toHaveCount(0);
    await expect(planned.getByLabel('Force WO for ASSY-FRAME')).toBeDisabled();
    await finishBookFiles(page, 'completed');
    const reviewed = page.getByRole('region', { name: 'Reviewed units' });
    await expect(reviewed).toContainText('Welded frame');
    await expect(branch).toHaveAttribute('data-browse-identity', 'preserve');
    await expect(reviewed).not.toContainText('Cut bracket');
    await expect(reviewed.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
    await reviewed.getByLabel('I accept these warnings').check();
    await expect(reviewed.getByRole('button', { name: 'Print', exact: true })).toBeEnabled();
  });

  test('a failed or superseded Book cannot leave a working tree on screen @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await openServiceWorkflow(page, 'Book Builder');
    await holdOriginals(page);
    await page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }).check();
    await expect(page.getByRole('region', { name: 'Planned units' })).toContainText('Welded frame');
    await finishBookFiles(page, 'failed');
    await expect(page.getByRole('alert')).toContainText('preparation failed');
    await expect(page.getByRole('region', { name: 'Book components' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Print', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
    await holdOriginals(page);
    await page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }).check();
    await expect(page.getByRole('region', { name: 'Planned units' })).toContainText('Welded frame');
    await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Select Sales Order SO2', exact: true }).check();
    await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText('UTLN-OTHER');
    await finishBookFiles(page, 'completed');
    await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText('UTLN-OTHER');
    await expect(page.getByRole('region', { name: 'Planned units' })).toHaveCount(0);
  });

  test('Book refuses a different generation after component browsing @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await openServiceWorkflow(page, 'Book Builder');
    await holdOriginals(page);
    await page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }).check();
    await expect(page.getByRole('region', { name: 'Planned units' })).toContainText('Welded frame');
    await finishBookFiles(page, 'different-generation');
    await expect(page.getByRole('alert')).toContainText('Book status is unavailable');
    await expect(page.getByRole('region', { name: 'Book components' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Print', exact: true })).toHaveCount(0);
  });
  test('Book loads the first component page with its completed preparation @unattended', async ({
    page,
  }, info) => {
    await openAdmin(page);
    await openServiceWorkflow(page, 'Book Builder');
    const pick = page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true });
    await expect(pick).toBeEnabled();
    await page.evaluate(() => {
      const api = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke(
              command: string,
              args: { params?: { path?: string; body: string } },
            ): Promise<{ bodyBase64: string }>;
          };
        }
      ).__TAURI_INTERNALS__;
      const original = api.invoke;
      const observed: { path: string; start: number; end?: number; components?: unknown }[] = [];
      Object.assign(window, { __bookReadyTrace: observed });
      api.invoke = async (command, args) => {
        const p = args?.params;
        if (!p?.path) return original(command, args);
        const body = JSON.parse(p.body);
        const call = {
          path: p.path,
          start: performance.now(),
          end: 0,
          components: body.components,
          waitMs: body.wait_ms,
        };
        observed.push(call);
        if (p.path === '/inventory/query' || p.path === '/library/status') {
          await new Promise((done) => setTimeout(done, 100));
        }
        const result = await original(command, args);
        if (p.path === '/books/prepare') {
          const reply = JSON.parse(atob(result.bodyBase64));
          reply.state = 'queued';
          reply.reviewed = null;
          result.bodyBase64 = btoa(JSON.stringify(reply));
        }
        call.end = performance.now();
        return result;
      };
      (
        document.querySelector('[aria-label="Select Sales Order SO1"]') as HTMLElement
      ).addEventListener('click', () => performance.mark('order-picked'), { once: true });
      const observer = new MutationObserver(() => {
        if (
          document
            .querySelector('[aria-label="Book components"]')
            ?.textContent?.includes('Welded frame')
        ) {
          performance.mark('book-first-component');
          observer.disconnect();
        }
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await pick.check();
    await expect(page.getByRole('region', { name: 'Book components' })).toContainText(
      'Welded frame',
    );
    const { elapsedMs, calls } = await page.evaluate(() => ({
      elapsedMs: Math.round(
        performance.measure('order-to-components', 'order-picked', 'book-first-component').duration,
      ),
      calls: (
        window as unknown as {
          __bookReadyTrace: {
            path: string;
            start: number;
            end: number;
            components?: { path?: number[] };
            waitMs?: number;
          }[];
        }
      ).__bookReadyTrace,
    }));
    await info.attach('kiosk-book-selection', {
      body: JSON.stringify({ elapsedMs, calls }),
      contentType: 'application/json',
    });
    const inventory = calls.find((row) => row.path === '/inventory/query')!;
    const library = calls.find((row) => row.path === '/library/status')!;
    const statuses = calls.filter((row) => row.path === '/books/job-status');
    console.log(
      'Book selection to first component:',
      elapsedMs,
      'ms; status reads:',
      statuses.length,
    );
    expect(library.start).toBeLessThan(inventory.end);
    expect(statuses[0].components).toBeDefined();
    expect(statuses[0].waitMs).toBe(750);
    expect(statuses.filter((row) => !row.components?.path?.length)).toHaveLength(1);
  });

  for (const [status, completionWait] of [
    [400, false],
    [422, false],
    [400, true],
  ] as const) {
    test(`Book reads completed components on an older service returning ${status} with completion wait ${completionWait} @unattended`, async ({
      page,
    }) => {
      await openAdmin(page);
      await openServiceWorkflow(page, 'Book Builder');
      await page.evaluate(
        ({ unsupported, supportsWait }) => {
          const api = (
            window as unknown as {
              __TAURI_INTERNALS__: {
                invoke(
                  command: string,
                  args: { params?: { path: string; body: string } },
                ): Promise<{ bodyBase64: string }>;
              };
            }
          ).__TAURI_INTERNALS__;
          const original = api.invoke;
          const waits: boolean[] = [];
          Object.assign(window, { __bookWaits: waits });
          api.invoke = async (command, args) => {
            const p = args?.params;
            if (p?.path === '/books/job-status') {
              const body = JSON.parse(p.body);
              const wait = 'wait_ms' in body;
              waits.push(wait);
              if (body.wait_for || (wait && !supportsWait))
                return {
                  status: unsupported,
                  headers: {},
                  bodyBase64: btoa('{"error":"invalid"}'),
                };
            }
            const result = await original(command, args);
            if (p?.path === '/books/prepare') {
              const body = JSON.parse(atob(result.bodyBase64));
              result.bodyBase64 = btoa(
                JSON.stringify({ ...body, state: 'queued', reviewed: null }),
              );
            }
            return result;
          };
        },
        { unsupported: status, supportsWait: completionWait },
      );
      const review = page.getByRole('region', { name: 'Reviewed units' });
      await page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }).check();
      await expect(review).toContainText('Welded frame');
      await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
      await page.getByRole('checkbox', { name: 'Select Sales Order SO2', exact: true }).check();
      await expect(review).toContainText('UTLN-OTHER');
      await expect(review).toContainText('Welded frame');
      expect(
        await page.evaluate(() =>
          (window as unknown as { __bookWaits: boolean[] }).__bookWaits.filter(Boolean),
        ),
      ).toEqual(completionWait ? [true, true, true] : [true, true]);
    });
  }
}
