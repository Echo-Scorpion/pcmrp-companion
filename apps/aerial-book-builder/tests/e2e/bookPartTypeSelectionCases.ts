import { expect, test, type Page } from '@playwright/test';
import { finishBookFiles, holdOriginals } from './bookReadyCases';
import { openServiceWorkflow } from './serviceNavigation';

function checkbox(page: Page, part: string) {
  return page.getByRole('checkbox', {
    name: 'Select ' + part + ' for part type change',
    exact: true,
  });
}
function group(page: Page) {
  return page.getByRole('form', { name: 'Assign selected part types' });
}
async function bookWrites(page: Page) {
  return page.evaluate(() =>
    window.__inventoryRequests
      .filter((r) => r.params.path === '/policy/classifications')
      .map((r) => ({ id: r.params.commandId, body: JSON.parse(r.params.body) })),
  );
}
async function chooseBook(page: Page) {
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }).check();
}

function holdNextBook(page: Page) {
  return page.evaluate(() => {
    delete window.__releaseBookReply;
    window.__holdBookReply = () =>
      new Promise<void>((release) => {
        window.__releaseBookReply = release;
        delete window.__holdBookReply;
      });
  });
}

async function editWithBusySource(
  page: Page,
  fault: 'temporary inventory' | 'unavailable library',
) {
  await chooseBook(page);
  const badge = page.getByRole('button', { name: 'Change type for FAB-001', exact: true });
  await expect(badge).toHaveText('CNC Plasma');
  await checkbox(page, 'FAB-001').check();
  await page.evaluate((failure) => {
    const api = window.__TAURI_INTERNALS__ as unknown as {
      invoke(command: string, args: { params: { path?: string; body: string } }): Promise<unknown>;
    };
    const original = api.invoke;
    const inventoryReads = new Set<number>();
    window.addEventListener(
      'restore-book-source',
      () => {
        api.invoke = original;
      },
      { once: true },
    );
    api.invoke = async (command, args) => {
      const { path, body } = args.params;
      if (window.__inventoryScenario.revision === '2') {
        const limit: number | null = path === '/inventory/query' ? JSON.parse(body).limit : null;
        if (
          (failure === 'temporary inventory' && limit !== null && !inventoryReads.has(limit)) ||
          (failure === 'unavailable library' && path === '/library/status')
        ) {
          if (limit !== null) inventoryReads.add(limit);
          window.__inventoryRequests.push({
            method: 'fixture.unavailable-source',
            params: { path: path! },
          });
          return { status: 503, headers: {}, bodyBase64: btoa('{}') };
        }
      }
      return original(command, args);
    };
  }, fault);
  await group(page).getByLabel('Part type for selected parts').selectOption('FAB');
  await group(page).getByRole('button', { name: 'Apply to 1 part', exact: true }).click();
  return badge;
}

function sourceFailures(page: Page) {
  return page.evaluate(
    () =>
      window.__inventoryRequests.filter(
        (request) => request.method === 'fixture.unavailable-source',
      ).length,
  );
}

function preparationCommands(page: Page) {
  return page.evaluate(() =>
    window.__inventoryRequests
      .filter((request) => request.params.path === '/books/prepare')
      .map((request) => request.params.commandId),
  );
}

function threeBookParts(page: Page) {
  return page.evaluate(() => {
    window.__bookComponentFixture = () => ({
      total: 3,
      component_count: 3,
      rows: ['FAB-001', 'FAB-002', 'FAB-003'].map((part_number) => ({
        part_number,
        description: part_number,
        has_children: false,
        ticket_type: (
          part_number === 'FAB-001'
            ? BigInt(window.__inventoryScenario.revision) >= 2n
            : window.__inventoryScenario.revision === '3'
        )
          ? 'FAB'
          : 'CNC Plasma',
        qty_per: 1,
        qty_required: 1,
        on_hand: 2,
        net_needed: 0,
        lead_days: 4,
        can_force_work_order: true,
      })),
    });
  });
}

export function bookPartTypeSelectionCases(openAdmin: (page: Page) => Promise<void>) {
  for (const stage of ['admission', 'drawing checks', 'lost admission reply'] as const) {
    test(`Book accepts consecutive part type changes during ${stage} @unattended`, async ({
      page,
    }) => {
      await openAdmin(page);
      await threeBookParts(page);
      await chooseBook(page);
      const tree = page.getByRole('region', { name: 'Book components' });
      const badge = (part: string) =>
        tree.getByRole('button', { name: 'Change type for ' + part, exact: true });
      const first = badge('FAB-001'),
        second = badge('FAB-002');
      const print = page.getByRole('button', { name: 'Print', exact: true });
      await first.click();
      await page.getByLabel('Part classification', { exact: true }).selectOption('FAB');
      if (stage !== 'drawing checks') await holdNextBook(page);
      else await holdOriginals(page);
      if (stage === 'lost admission reply')
        await page.evaluate(() => {
          const api = window.__TAURI_INTERNALS__ as unknown as {
            invoke(command: string, args: { params: Record<string, string> }): Promise<unknown>;
          };
          const original = api.invoke;
          let retained: { id: string; reply: unknown } | undefined;
          api.invoke = async (command, args) => {
            if (args.params.path !== '/books/prepare') return original(command, args);
            if (retained && args.params.commandId === retained.id) {
              window.__inventoryRequests.push({ method: command, params: args.params });
              return retained.reply;
            }
            const reply = await original(command, args);
            if (!retained) {
              retained = { id: args.params.commandId, reply };
              throw new Error('Lost the earlier preparation acknowledgement');
            }
            return reply;
          };
        });
      await page.getByRole('button', { name: 'Apply change', exact: true }).click();
      if (stage !== 'drawing checks') {
        await expect.poll(() => page.evaluate(() => !!window.__releaseBookReply)).toBe(true);
      } else {
        await expect
          .poll(() =>
            page.evaluate(() =>
              window.__inventoryRequests.some(
                (r) =>
                  r.params.path === '/books/job-status' &&
                  JSON.parse(r.params.body).wait_for === 'completion',
              ),
            ),
          )
          .toBe(true);
      }
      await expect(first).toHaveText('FAB');
      await expect(print).toBeDisabled();
      await expect(page.getByLabel('Force WO for FAB-002')).toBeDisabled();
      if (stage !== 'drawing checks') {
        await second.click();
        await page.getByLabel('Part classification', { exact: true }).selectOption('FAB');
        await page.getByRole('button', { name: 'Apply change', exact: true }).click();
      } else {
        await checkbox(page, 'FAB-002').check();
        await checkbox(page, 'FAB-003').check();
        await group(page).getByLabel('Part type for selected parts').selectOption('FAB');
        await group(page).getByRole('button', { name: 'Apply to 2 parts' }).click();
      }
      await expect(second).toHaveText('FAB');
      await expect(first).toHaveText('FAB');
      await expect(print).toBeDisabled();
      const writes = await bookWrites(page);
      expect(writes.map((w) => w.body.expected_revision)).toEqual(['1', '2']);
      expect(new Set(writes.map((w) => w.id)).size).toBe(2);
      expect(writes[1].body.parts.map((p: { part_number: string }) => p.part_number)).toEqual(
        stage === 'drawing checks' ? ['FAB-002', 'FAB-003'] : ['FAB-002'],
      );
      if (stage !== 'drawing checks') await page.evaluate(() => window.__releaseBookReply?.());
      else await finishBookFiles(page, 'completed');
      if (stage === 'lost admission reply') {
        const recover = page.getByRole('button', { name: 'Recover Book preparation', exact: true });
        await expect(recover).toBeVisible();
        await expect(print).toBeDisabled();
        const before = await preparationCommands(page);
        expect(before).toHaveLength(2);
        await recover.click();
        await expect.poll(() => preparationCommands(page)).toHaveLength(4);
        expect((await preparationCommands(page)).slice(0, 3)).toEqual([...before, before[1]]);
      }
      await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
        'Policy revision 3',
      );
      await page.getByLabel('I accept these warnings').check();
      await expect(print).toBeEnabled();
      expect(new Set(await preparationCommands(page)).size).toBe(3);
    });
  }

  test('Book retains the original review for an unconfirmed second edit across a restart @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await threeBookParts(page);
    await chooseBook(page);
    const badge = (part: string) =>
      page.getByRole('button', { name: 'Change type for ' + part, exact: true });
    const apply = page.getByRole('button', { name: 'Apply change', exact: true });
    const choice = page.getByLabel('Part classification', { exact: true });
    await badge('FAB-001').click();
    await choice.selectOption('FAB');
    await holdNextBook(page);
    await apply.click();
    await expect.poll(() => page.evaluate(() => !!window.__releaseBookReply)).toBe(true);
    await badge('FAB-002').click();
    await choice.selectOption('FAB');
    await page.evaluate(() => {
      window.__inventoryScenario.loseWrite = true;
    });
    await apply.click();
    await expect(
      page.getByRole('button', { name: 'Retry same change', exact: true }),
    ).toBeEnabled();
    await page.evaluate(() => window.__releaseBookReply?.());
    await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
      'Policy revision 2',
    );
    await openAdmin(page);
    await openServiceWorkflow(page, 'Book Builder');
    await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
      'Policy revision 1',
    );
    await page.getByRole('button', { name: 'View part change', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Edit part FAB-002' })).toContainText('FAB-002');
    await expect(
      page.getByRole('button', { name: 'Retry same change', exact: true }),
    ).toBeEnabled();
    expect(await bookWrites(page)).toEqual([]);
  });

  test('Book requires current part details for lead changes when the source refreshes @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await chooseBook(page);
    await page
      .getByRole('button', { name: 'Edit type or lead time for FAB-001', exact: true })
      .click();
    await page.getByLabel('Policy change', { exact: true }).selectOption('type-default');
    await page.getByLabel('Part Type default days', { exact: true }).fill('12');
    const apply = page.getByRole('button', { name: 'Apply change', exact: true });
    await expect(apply).toBeEnabled();
    await page.evaluate(() => {
      window.__inventoryScenario.generation = 'b'.repeat(64);
      window.__inventoryEndStream();
    });
    await expect(
      page.getByText('Inventory refreshed while this part was open.', { exact: false }),
    ).toBeVisible();
    await expect(apply).toBeDisabled();
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.filter((r) => r.params.path === '/policy/type-default'),
      ),
    ).toEqual([]);
  });

  test('Book verifies an unrecognized BOM component in Inventory before classification @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await page.evaluate(() => {
      window.__bookComponentFixture = () => ({
        total: 1,
        component_count: 1,
        rows: [
          {
            part_number: 'MISSING-PART',
            description: 'Unresolved component',
            has_children: false,
            ticket_type: 'FAB',
            qty_per: 1,
            qty_required: 1,
            on_hand: 0,
            net_needed: 1,
            lead_days: null,
            can_force_work_order: false,
          },
        ],
      });
    });
    await chooseBook(page);
    await page.getByRole('button', { name: 'Change type for MISSING-PART', exact: true }).click();
    await expect(
      page.getByText('The part could not be opened in current Inventory.'),
    ).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await bookWrites(page)).toEqual([]);
  });

  test('Book makes the next type editor ready before a delayed recalculation finishes @unattended', async ({
    page,
  }, info) => {
    await openAdmin(page);
    await threeBookParts(page);
    await chooseBook(page);
    const tree = page.getByRole('region', { name: 'Book components' });
    await tree.getByRole('button', { name: 'Change type for FAB-001', exact: true }).click();
    await page.getByLabel('Part classification', { exact: true }).selectOption('FAB');
    await page.evaluate(() => {
      const api = window.__TAURI_INTERNALS__ as unknown as {
        invoke(command: string, args: { params: { path?: string } }): Promise<unknown>;
      };
      const original = api.invoke;
      api.invoke = async (command, args) => {
        const result = await original(command, args);
        if (args.params.path === '/policy/classifications')
          performance.mark('classification-confirmed');
        if (args.params.path === '/books/prepare') {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          performance.mark('recalculation-released');
        }
        return result;
      };
    });
    await page.getByRole('button', { name: 'Apply change', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await tree.getByRole('button', { name: 'Change type for FAB-002', exact: true }).click();
    await expect(page.getByLabel('Part classification', { exact: true })).toBeEnabled();
    const timing = await page.evaluate(() => ({
      receiptToNextEditorMs: Math.round(
        performance.now() - performance.getEntriesByName('classification-confirmed')[0].startTime,
      ),
      recalculationReleased: performance.getEntriesByName('recalculation-released').length > 0,
    }));
    await info.attach('consecutive-edit-timing', {
      body: JSON.stringify(timing),
      contentType: 'application/json',
    });
    console.log('Book consecutive edit timing', JSON.stringify(timing));
    expect(timing.recalculationReleased).toBe(false);
  });
  test('Book keeps the last row stationary and shows its last source check while disconnected @unattended', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 733, height: 532 });
    const checked = '2026-11-23T18:26:00Z';
    await page.addInitScript((when) => {
      window.__sourceCheckFixture = {
        captured: '2026-11-23T18:00:00Z',
        stale: false,
        check: {
          outcome: 'unchanged',
          checked_at: when,
          last_success_at: when,
          overdue: false,
        },
      };
    }, checked);
    await openAdmin(page);
    await page.evaluate(() => {
      window.__bookComponentFixture = () => ({
        total: 35,
        component_count: 35,
        rows: Array.from({ length: 35 }, (_, i) => ({
          part_number: i === 34 ? 'FAB-001' : `BRACKET-${i}`,
          description: 'Frame bracket',
          has_children: false,
          ticket_type: 'CNC Plasma',
          qty_per: 1,
          qty_required: 1,
          on_hand: 2,
          net_needed: 0,
          lead_days: 2,
          can_force_work_order: false,
        })),
      });
    });
    await chooseBook(page);
    const current = page.getByLabel('Current PCMRP source check');
    const saved = page.getByLabel('Last received PCMRP source check');
    const checkedTime = await page.evaluate((when) => new Date(when).toLocaleString(), checked);
    await expect(current).toContainText(checkedTime);
    const contents = page.getByRole('region', { name: 'Book components' });
    const last = contents.getByRole('button', { name: 'Change type for FAB-001', exact: true });
    await last.click();
    await page.getByLabel('Part classification', { exact: true }).selectOption('FAB');
    await holdNextBook(page);
    await page.getByRole('button', { name: 'Apply change', exact: true }).click();
    await expect.poll(() => page.evaluate(() => !!window.__releaseBookReply)).toBe(true);
    await expect(last).toHaveText('FAB');
    const panel = page.locator('.book-workspace-scroll');
    await panel.evaluate(async (el) => {
      el.scrollTop = el.scrollHeight;
      await new Promise<void>((ready) =>
        requestAnimationFrame(() => requestAnimationFrame(() => ready())),
      );
    });
    const geometry = () =>
      last.evaluate((node) => {
        const panel = node.closest('.book-workspace-scroll')!;
        return {
          top: Math.round(node.getBoundingClientRect().top),
          scroll: panel.scrollTop,
          height: panel.clientHeight,
        };
      });
    const before = await geometry();
    expect(before.scroll).toBeGreaterThan(100);
    await page.evaluate(() => window.__inventoryRefuse(503));
    await expect(page.getByText(/Service disconnected.*last Book data/)).toBeVisible();
    expect(await geometry()).toEqual(before);
    await expect(saved).toBeVisible();
    await expect(saved).toContainText(checkedTime);
    await expect(current).toHaveCount(0);
    await expect(last).toHaveText('FAB');
    await expect(last).toBeDisabled();
    await page.evaluate(() => {
      window.__inventoryScenario.forbidden = true;
      window.__inventoryScenario.offline = false;
    });
    await expect(page.getByText('Access unavailable', { exact: true })).toBeAttached();
    await expect(contents).toHaveCount(0);
    await expect(saved).toHaveCount(0);
    await expect(current).toHaveCount(0);
    await page.evaluate(() => window.__releaseBookReply?.());
    await expect(contents).toHaveCount(0);
  });

  test('Book automatically recovers a busy source read after a confirmed part type save @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    const badge = await editWithBusySource(page, 'temporary inventory');
    await expect.poll(() => sourceFailures(page)).toBeGreaterThan(0);
    await expect(badge).toHaveText('FAB');
    await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
      'Policy revision 2',
    );
    await expect(badge).toBeEnabled();
    await expect(checkbox(page, 'FAB-001')).toBeChecked();
    await expect(page.getByRole('button', { name: 'Retry preview', exact: true })).toHaveCount(0);
    expect(await bookWrites(page)).toHaveLength(1);
    expect(new Set(await preparationCommands(page)).size).toBe(2);
    expect(await preparationCommands(page)).toHaveLength(2);
  });

  test('Book stops retrying unavailable source reads and preserves the original unconfirmed preparation @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    const badge = await editWithBusySource(page, 'unavailable library');
    const retry = page.getByRole('button', { name: 'Retry preview', exact: true });
    await expect(retry).toBeVisible();
    const failures = await sourceFailures(page);
    expect(failures).toBeGreaterThan(1);
    expect(failures).toBeLessThanOrEqual(3);
    await expect(badge).toHaveText('FAB');
    await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
    const before = await preparationCommands(page);
    expect(before).toHaveLength(1);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('restore-book-source'));
      window.__loseBookPrepareReply = true;
    });
    await retry.click();
    const recover = page.getByRole('button', { name: 'Recover Book preparation', exact: true });
    await expect(recover).toBeVisible();
    const submitted = await preparationCommands(page);
    expect(submitted).toHaveLength(2);
    await expect(retry).toHaveCount(0);
    await recover.click();
    await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
      'Policy revision 2',
    );
    await expect(recover).toHaveCount(0);
    expect(await preparationCommands(page)).toEqual([...submitted, submitted[1]]);
    expect(await bookWrites(page)).toHaveLength(1);
  });

  for (const mode of ['single', 'bulk'] as const) {
    test(`Book keeps an expanded sub-BOM and its visible row in place through a ${mode} part type save @unattended`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1100, height: 600 });
      await openAdmin(page);
      await page.evaluate(() => {
        window.__bookComponentFixture = (path) => {
          const parts =
            path.length === 0
              ? ['ASSEMBLY']
              : path.length === 1
                ? ['SUB-FRAME']
                : Array.from({ length: 32 }, (_, i) =>
                    i === 18 ? 'FAB-001' : i === 19 ? 'FAB-002' : `SPACER-${i}`,
                  );
          return {
            total: parts.length,
            component_count: 34,
            rows: parts.map((part_number) => ({
              part_number,
              description: 'Fixture ' + part_number,
              has_children: path.length < 2,
              ticket_type:
                /^FAB-/.test(part_number) && window.__inventoryScenario.revision === '2'
                  ? 'FAB'
                  : 'CNC Plasma',
              qty_per: 1,
              qty_required: 1,
              on_hand: 2,
              net_needed: 0,
              lead_days: 3,
              can_force_work_order: false,
            })),
          };
        };
      });
      await chooseBook(page);
      const tree = page.getByRole('region', { name: 'Book components' });
      const branch = tree.getByRole('button', { name: /components of SUB-FRAME/ });
      await branch.click();
      const badge = tree.getByRole('button', { name: 'Change type for FAB-001', exact: true });
      await expect(badge).toHaveText('CNC Plasma');
      await checkbox(page, 'FAB-001').check();
      await page.getByLabel('I accept these warnings').check();
      const print = page.getByRole('button', { name: 'Print', exact: true });
      await expect(print).toBeEnabled();
      if (mode === 'single') {
        await badge.click();
        await page.getByLabel('Part classification', { exact: true }).selectOption('FAB');
      } else {
        await checkbox(page, 'FAB-002').check();
        await group(page).getByLabel('Part type for selected parts').selectOption('FAB');
      }
      const apply =
        mode === 'single'
          ? page.getByRole('button', { name: 'Apply change', exact: true })
          : group(page).getByRole('button', { name: 'Apply to 2 parts', exact: true });
      await apply.scrollIntoViewIfNeeded();
      // Mark the real row before Apply. Re-querying only by part number would miss a
      // collapse and re-mount of an identical row after the replacement review arrives.
      await badge.evaluate((node) => {
        node.closest('tr')!.dataset.bookContinuity = 'original';
      });
      const row = tree.locator('[data-book-continuity="original"]');
      const top = () => row.evaluate((node) => Math.round(node.getBoundingClientRect().top));
      const before = await top();
      await holdOriginals(page);
      await holdNextBook(page);
      await page.evaluate(() => {
        const api = window.__TAURI_INTERNALS__ as unknown as {
          invoke(command: string, args: { params: { path?: string } }): Promise<unknown>;
        };
        const original = api.invoke;
        const confirmed = new Promise<void>((resolve) =>
          window.addEventListener('confirm-book-assignment', () => resolve(), { once: true }),
        );
        api.invoke = async (command, args) => {
          const result = await original(command, args);
          if (args.params.path === '/policy/classifications') await confirmed;
          return result;
        };
      });
      if (mode === 'bulk') {
        // A saved Book can still be open when a new planning day starts.
        await page.evaluate(() => {
          window.__inventoryScenario.planningDate = '2026-10-12';
        });
      }
      await apply.click();
      const verifyPosition = async () => {
        await expect(row).toHaveCount(1);
        await expect(branch).toHaveAttribute('aria-expanded', 'true');
        await expect(checkbox(page, 'FAB-001')).toBeChecked();
        expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
      };
      await expect.poll(() => bookWrites(page)).toHaveLength(1);
      await verifyPosition();
      await expect(print).toBeDisabled();
      await page.evaluate(() => window.dispatchEvent(new Event('confirm-book-assignment')));
      await expect.poll(() => page.evaluate(() => !!window.__releaseBookReply)).toBe(true);
      await verifyPosition();
      await expect(badge).toHaveText('FAB');
      await expect(print).toBeDisabled();
      if (mode === 'single') {
        // A busy shared Inventory read can temporarily mark the connection offline
        // between a successful write and the replacement Book's admission.
        await page.evaluate(() => {
          const api = (
            window as unknown as {
              __TAURI_INTERNALS__: {
                invoke(command: string, args: { params?: { path: string } }): Promise<unknown>;
              };
            }
          ).__TAURI_INTERNALS__;
          const original = api.invoke;
          api.invoke = async (command, args) => {
            if (args.params?.path === '/inventory/query') {
              api.invoke = original;
              return { status: 503, headers: {}, bodyBase64: btoa('{}') };
            }
            return original(command, args);
          };
          window.__inventoryEndStream();
        });
        await expect(
          page.getByText('Offline · last received results', { exact: true }),
        ).toBeAttached();
        await verifyPosition();
        await expect(print).toBeDisabled();
        await expect(page.getByText('Connected', { exact: true })).toBeAttached();
      }
      await page.evaluate(() => window.__releaseBookReply?.());
      await expect
        .poll(() =>
          page.evaluate(() =>
            window.__inventoryRequests.some(
              (request) =>
                request.params.path === '/books/job-status' &&
                JSON.parse(request.params.body).wait_for === 'completion',
            ),
          ),
        )
        .toBe(true);
      await verifyPosition();
      await expect(print).toBeDisabled();
      await finishBookFiles(page, 'completed');
      await expect(badge).toBeEnabled();
      await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
        'Policy revision 2',
      );
      await verifyPosition();
      expect(await bookWrites(page)).toHaveLength(1);
      await expect(print).toBeDisabled();
      await page.getByLabel('I accept these warnings').check();
      await expect(print).toBeEnabled();
    });
  }

  for (const status of [503, 403] as const) {
    test(`Book protects the expanded sub-BOM when its replacement child page returns ${status} @unattended`, async ({
      page,
    }) => {
      await openAdmin(page);
      await chooseBook(page);
      const tree = page.getByRole('region', { name: 'Book components' });
      const badge = tree.getByRole('button', { name: 'Change type for FAB-001', exact: true });
      await expect(badge).toHaveText('CNC Plasma');
      await checkbox(page, 'FAB-001').check();
      await badge.evaluate((node) => {
        node.dataset.originalChild = 'yes';
      });
      await page.evaluate((code) => {
        const api = (
          window as unknown as {
            __TAURI_INTERNALS__: {
              invoke(
                command: string,
                args: { params?: { path: string; body: string } },
              ): Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__;
        const original = api.invoke;
        api.invoke = async (command, args) => {
          if (
            args.params?.path === '/books/job-status' &&
            JSON.parse(args.params.body).components?.path?.length &&
            window.__inventoryScenario.revision === '2'
          ) {
            api.invoke = original;
            return { status: code, headers: {}, bodyBase64: btoa('{}') };
          }
          return original(command, args);
        };
      }, status);
      await group(page).getByLabel('Part type for selected parts').selectOption('FAB');
      await group(page).getByRole('button', { name: 'Apply to 1 part' }).click();
      if (status === 403) {
        await expect(page.getByText('Access unavailable', { exact: true })).toBeAttached();
        await expect(tree).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Print', exact: true })).toHaveCount(0);
      } else {
        const retry = tree.getByRole('button', { name: 'Try again', exact: true });
        await expect(retry).toBeVisible();
        await expect(badge).toHaveAttribute('data-original-child', 'yes');
        await expect(badge).toHaveText('FAB');
        await expect(badge).toBeDisabled();
        await expect(checkbox(page, 'FAB-001')).toBeChecked();
        await retry.click();
        await expect(badge).toBeEnabled();
        await expect(badge).toHaveAttribute('data-original-child', 'yes');
        await expect(retry).toHaveCount(0);
      }
      expect(await bookWrites(page)).toHaveLength(1);
    });
  }

  test('Book keeps the visible tree, position and checked components while a confirmed type change prepares @unattended', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1000, height: 500 });
    await openAdmin(page);
    await chooseBook(page);
    const tree = page.getByRole('region', { name: 'Book components' });
    const badge = tree.getByRole('button', { name: 'Change type for FAB-001', exact: true });
    await expect(badge).toHaveText('CNC Plasma');
    await checkbox(page, 'FAB-001').check();
    await tree.getByRole('button', { name: 'Hide Details' }).click();
    await badge.evaluate((node) => {
      node.dataset.originalBookRow = 'same';
    });
    await holdNextBook(page);
    await badge.click();
    const position = () =>
      badge.evaluate((node) => {
        const panel = node.closest('.book-workspace-scroll')!;
        return Math.round(node.getBoundingClientRect().top - panel.getBoundingClientRect().top);
      });
    const originalTop = await position();
    await page.getByLabel('Part classification', { exact: true }).selectOption('FAB');
    await page.getByRole('button', { name: 'Apply change', exact: true }).click();
    await expect.poll(() => page.evaluate(() => !!window.__releaseBookReply)).toBe(true);
    await expect(badge).toHaveText('FAB');
    await expect(badge).toHaveAttribute('data-original-book-row', 'same');
    await expect(badge).toBeEnabled();
    await expect(checkbox(page, 'FAB-001')).toBeChecked();
    await expect(tree.getByRole('button', { name: 'Show Details' })).toBeVisible();
    expect(Math.abs((await position()) - originalTop)).toBeLessThanOrEqual(2);
    await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
    await page.evaluate(() => window.__releaseBookReply?.());
    await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
      'Policy revision 2',
    );
    await expect(badge).toBeEnabled();
    await expect(badge).toHaveText('FAB');
    await expect(badge).toHaveAttribute('data-original-book-row', 'same');
    await expect(checkbox(page, 'FAB-001')).toBeChecked();
    await expect(tree.getByRole('button', { name: 'Show Details' })).toBeVisible();
    expect(Math.abs((await position()) - originalTop)).toBeLessThanOrEqual(2);
    expect(await bookWrites(page)).toHaveLength(1);
    // Clear the override on the same checked part. The receipt confirms removal;
    // only the replacement page can identify the actual inherited PCMRP type.
    await holdNextBook(page);
    await group(page).getByLabel('Part type for selected parts').selectOption('');
    await group(page).getByRole('button', { name: 'Apply to 1 part' }).click();
    await expect(tree.getByText('Loading PCMRP type…')).toBeVisible();
    await expect.poll(() => page.evaluate(() => !!window.__releaseBookReply)).toBe(true);
    await page.evaluate(() => window.__releaseBookReply?.());
    await expect(badge).toHaveText('CNC Plasma');
    await expect(checkbox(page, 'FAB-001')).toBeChecked();
    expect((await bookWrites(page)).map((w) => w.body.expected_revision)).toEqual(['1', '2']);
  });

  test('a failed Book refresh keeps the confirmed type but printing waits for a newly reviewed Book @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await chooseBook(page);
    const tree = page.getByRole('region', { name: 'Book components' });
    const badge = tree.getByRole('button', { name: 'Change type for FAB-001', exact: true });
    await expect(badge).toHaveText('CNC Plasma');
    await checkbox(page, 'FAB-001').check();
    await page.evaluate(() => {
      const api = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke(command: string, args: { params?: { path?: string } }): Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const original = api.invoke;
      let refuse = true;
      api.invoke = (command, args) => {
        if (refuse && args.params?.path === '/books/prepare') {
          refuse = false;
          return Promise.resolve({
            status: 409,
            headers: {},
            bodyBase64: btoa(JSON.stringify({ reason: 'stale_basis' })),
          });
        }
        return original(command, args);
      };
    });
    await group(page).getByLabel('Part type for selected parts').selectOption('FAB');
    await group(page).getByRole('button', { name: 'Apply to 1 part' }).click();
    const retry = page.getByRole('button', { name: 'Retry preview', exact: true });
    await expect(retry).toBeVisible();
    await expect(badge).toHaveText('FAB');
    await expect(checkbox(page, 'FAB-001')).toBeChecked();
    await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
    await retry.click();
    await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
      'Policy revision 2',
    );
    await expect(badge).toBeEnabled();
    await expect(checkbox(page, 'FAB-001')).toBeChecked();
    expect(await bookWrites(page)).toHaveLength(1);
  });
  test('Book bulk selection shares repeated component checkboxes and updates the current review once @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await page.evaluate(() => {
      window.__bookComponentFixture = (path) => {
        const parts = path.length ? ['FAB-001'] : ['FAB-002', 'FAB-003'];
        return {
          total: parts.length,
          component_count: 4,
          shortage_count: 0,
          rows: parts.map((part_number) => ({
            part_number,
            description: part_number === 'FAB-001' ? 'Common plate' : 'Fixture frame',
            ticket_type: 'CNC Plasma',
            has_children: !path.length,
            qty_per: 1,
            qty_required: 1,
            on_hand: 2,
            net_needed: 0,
            lead_days: 1,
            can_force_work_order: !path.length,
          })),
        };
      };
    });
    await chooseBook(page);
    const repeated = checkbox(page, 'FAB-001');
    await expect(repeated).toHaveCount(2);
    await checkbox(page, 'FAB-002').check();
    await checkbox(page, 'FAB-003').click({ modifiers: ['Shift'] });
    await expect(group(page).getByText('3 parts selected')).toBeVisible();
    await expect(repeated.last()).toBeChecked();
    await checkbox(page, 'FAB-003').uncheck();
    await checkbox(page, 'FAB-002').click({ modifiers: ['Shift'] });
    await expect(group(page)).toHaveCount(0);
    await repeated.first().check();
    await expect(repeated.last()).toBeChecked();
    await expect(
      group(page).getByRole('button', { name: 'Apply to 1 part', exact: true }),
    ).toBeDisabled();
    await checkbox(page, 'FAB-002').check();
    await expect(page.getByLabel('Force WO for FAB-002')).not.toBeChecked();
    await group(page).getByLabel('Part type for selected parts').selectOption('FAB');
    await page.evaluate(() => {
      delete window.__bookComponentFixture;
    });
    await group(page).getByRole('button', { name: 'Apply to 2 parts', exact: true }).click();
    const review = page.getByRole('region', { name: 'Reviewed units' });
    await expect(review).toContainText('Policy revision 2');
    const plateTypes = review.getByRole('button', { name: 'Change type for FAB-001', exact: true });
    await expect(plateTypes.first()).toHaveText('FAB');
    await expect(plateTypes.filter({ hasNotText: /^FAB$/ })).toHaveCount(0);
    await expect(group(page)).toContainText('2 parts selected');
    await expect(checkbox(page, 'FAB-001')).toBeChecked();
    const writes = await bookWrites(page);
    expect(writes).toHaveLength(1);
    expect(writes[0].body.expected_revision).toBe('1');
    expect(writes[0].body.parts).toEqual([
      { part_number: 'FAB-001', ticket_type: 'FAB' },
      { part_number: 'FAB-002', ticket_type: 'FAB' },
    ]);
    const preparations = await page.evaluate(async () =>
      Promise.all(
        window.__inventoryRequests
          .filter((r) => r.params.path === '/books/prepare')
          .map(async (r) => {
            const saved = await window.__bookJob(r.params.commandId.replaceAll('-', ''));
            return saved?.kind === 'prepare'
              ? [
                  saved.revision,
                  saved.componentType,
                  saved.selection.forced_work_order_part_numbers,
                ]
              : null;
          }),
      ),
    );
    expect(preparations).toEqual([
      ['1', 'CNC Plasma', []],
      ['2', 'FAB', []],
    ]);
    const badges = ['FAB-001', 'FAB-002'].map((part) =>
      page.getByRole('button', { name: 'Change type for ' + part, exact: true }),
    );
    await openServiceWorkflow(page, 'Inventory');
    for (const badge of badges) await expect(badge).toHaveText('FAB');
    await openServiceWorkflow(page, 'Work Orders');
    await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
    await page.getByRole('option', { name: /FAB-001/ }).click();
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('button', { name: 'Components for FAB-001', exact: true }).click();
    for (const badge of badges) await expect(badge).toHaveText('FAB');
    expect(await bookWrites(page)).toEqual(writes);
  });

  test('Book bulk recovery shows the exact retained parts, preserves forced tickets, and refreshes the original order @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await chooseBook(page);
    const force = page.getByRole('checkbox', {
      name: 'Force WO for ASSY-FRAME',
      exact: true,
    });
    await force.check();
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__inventoryRequests.filter((r) => r.params.path === '/books/prepare').length,
        ),
      )
      .toBe(2);
    await checkbox(page, 'ASSY-FRAME').check();
    await checkbox(page, 'FAB-001').check();
    await group(page).getByLabel('Part type for selected parts').selectOption('FAB');
    await page.evaluate(() => {
      window.__inventoryScenario.loseWrite = true;
    });
    await group(page).getByRole('button', { name: 'Apply to 2 parts', exact: true }).click();
    const retry = page.getByRole('button', { name: 'Retry same change', exact: true });
    await expect(retry).toBeVisible();
    await expect(page.getByRole('button', { name: 'Build PDF', exact: true })).toBeDisabled();
    await page.getByText('Show 2 affected part numbers').click();
    await expect(page.getByLabel('Affected part numbers')).toContainText('ASSY-FRAME');
    await expect(page.getByLabel('Affected part numbers')).toContainText('FAB-001');
    expect(await bookWrites(page)).toHaveLength(1);
    await retry.click();
    await expect(retry).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
      'Policy revision 2',
    );
    await expect(force).toBeChecked();
    await expect(page.getByLabel('Order or part numbers')).toHaveValue('SO1');
    const writes = await bookWrites(page);
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    const forced = await page.evaluate(() =>
      window.__inventoryRequests
        .filter((r) => r.params.path === '/books/prepare')
        .map((r) => JSON.parse(r.params.body).forced_work_order_part_numbers),
    );
    expect(forced).toEqual([[], ['ASSY-FRAME'], ['ASSY-FRAME']]);
  });

  test('Book bulk rejection keeps the selection and accepts a new choice with current Settings @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await chooseBook(page);
    await checkbox(page, 'FAB-001').check();
    await group(page).getByLabel('Part type for selected parts').selectOption('FAB');
    await page.evaluate(() => {
      window.__inventoryScenario.revision = '2';
    });
    await group(page).getByRole('button', { name: 'Apply to 1 part', exact: true }).click();
    await expect(
      page.getByText('Part types changed before the assignment was applied.', { exact: false }),
    ).toBeVisible();
    await expect(group(page)).toBeVisible();
    await expect(checkbox(page, 'FAB-001')).toBeChecked();
    await expect(page.getByRole('button', { name: 'Refresh Book', exact: true })).toHaveCount(0);
    expect((await bookWrites(page)).map((write) => write.body.expected_revision)).toEqual(['1']);
    await expect(group(page).getByRole('button', { name: 'Apply to 1 part' })).toBeDisabled();
    await group(page).getByLabel('Part type for selected parts').selectOption('FAB');
    await group(page).getByRole('button', { name: 'Apply to 1 part', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
      'Policy revision 3',
    );
    await expect(checkbox(page, 'FAB-001')).toBeChecked();
    expect((await bookWrites(page)).map((write) => write.body.expected_revision)).toEqual([
      '1',
      '2',
    ]);
  });

  test('Book bulk selection is cleared when changing a Book or leaving its workspace @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await chooseBook(page);
    await checkbox(page, 'FAB-001').check();
    await expect(group(page)).toBeVisible();
    await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
    await expect(group(page)).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'Select Sales Order SO2', exact: true }).check();
    await expect(checkbox(page, 'FAB-001')).not.toBeChecked();
    await checkbox(page, 'FAB-001').check();
    await openServiceWorkflow(page, 'Inventory');
    await openServiceWorkflow(page, 'Book Builder');
    await expect(checkbox(page, 'FAB-001')).not.toBeChecked();
    await expect(group(page)).toHaveCount(0);
    expect(await bookWrites(page)).toHaveLength(0);
  });
}
