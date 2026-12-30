// Run against the built React app, with no preview server or desktop installation.
import { chromium, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openServiceWorkflow } from '../tests/e2e/serviceNavigation.ts';
import { missingDrawing, PilotChecks, checkDesktopProbe } from './mrp-pilot-checks.mjs';
import { bounded, pilotWorker } from './mrp-pilot-worker.mjs';

if (process.platform !== 'win32' || process.argv.length !== 2) {
  throw new Error('Run the Windows pilot rehearsal without arguments.');
}

const python = fileURLToPath(new URL('../../../python/', import.meta.url));
const worker = pilotWorker(
  spawn('python.exe', ['-B', '-m', 'pilot_tests.mrp_pilot'], {
    cwd: python,
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  }),
);
const pending = new Set();

async function exercise(browser, context, checks) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 960 },
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(90_000);
  page.on('pageerror', () => worker.abort('Unexpected application error'));
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (
      url.origin !== 'https://pilot.invalid' ||
      !/^[a-zA-Z0-9_./-]+$/.test(file) ||
      file.includes('..') ||
      file.startsWith('/')
    ) {
      worker.abort('Unexpected browser request');
      return route.abort();
    }
    return route.fulfill({ path: fileURLToPath(new URL('../dist/' + file, import.meta.url)) });
  });
  await page.exposeFunction('practiceCall', async (command, args) => {
    if (command !== 'sidecar_call' || !args?.method) throw worker.abort('Unexpected shell command');
    if (args.method === 'runtime.context') {
      // These two fields belong to the Rust detached shell.
      return { ...context, desktopVersion: '0.0.0', detachedPreview: true };
    }
    checkDesktopProbe(args.method);
    const call = checks.call(args.method, args.params);
    pending.add(call);
    try {
      return await call;
    } catch (error) {
      // PilotChecks replaces transport/parser exceptions with static messages.
      throw worker.abort(error.message);
    } finally {
      pending.delete(call);
    }
  });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'isTauri', { value: true });
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {
        async invoke(command, args) {
          if (args?.method === 'service.stream.read') {
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
          return window.practiceCall(command, args);
        },
      },
    });
  });
  await page.goto('https://pilot.invalid/');
  const visible = expect.configure({ timeout: 90_000 });
  await visible(page.getByText(/Local preview .* separate copy of UTEM-Practice/)).toBeVisible();
  await visible(page.getByRole('status')).toHaveText('Connected');
  await visible(page.getByText('PILOT-STOCK', { exact: true }).first()).toBeVisible();
  await openServiceWorkflow(page, 'Drawings');
  const drawing = page.getByRole('button', { name: /^COMP\.pdf 1 page/ });
  await drawing.click();
  await visible(page.getByRole('img', { name: 'COMP.pdf, page 1' })).toHaveAttribute(
    'data-rendered-page',
    '1',
  );
  await openServiceWorkflow(page, 'Production Reports');
  await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1');
  const componentRow = page.getByRole('row').filter({
    has: page.getByRole('button', { name: 'View components of COMP', exact: true }),
  });
  await visible(componentRow.getByRole('cell', { name: '7', exact: true })).toBeVisible();
  const report = page.getByRole('button', { name: 'Generate PDF', exact: true });
  await visible(report).toBeEnabled();
  await report.click();
  await visible(page.getByRole('button', { name: 'Save PDF', exact: true })).toBeEnabled();
  await openServiceWorkflow(page, 'Work Orders');
  const assembly = page.getByLabel('Assembly part number', { exact: true });
  await visible(assembly).toBeEditable();
  await assembly.fill('UTLN-TEST');
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Search assemblies' })
    .getByRole('option', { name: /UTLN-TEST/ })
    .click();
  await visible(assembly).toHaveValue('UTLN-TEST');
  await page.getByRole('spinbutton', { name: 'Manual quantity' }).fill('3');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await visible(page.getByRole('spinbutton', { name: 'Quantity for UTLN-TEST' })).toHaveValue('3');
  await page.getByRole('button', { name: 'Components for UTLN-TEST' }).click();
  const components = page.getByRole('table', {
    name: 'Direct components · required for manual quantity 3',
  });
  await visible(components.getByRole('cell', { name: '30', exact: true })).toBeVisible();
  // Let each automatic preview finish before changing the selection. Otherwise
  // React may stop polling a superseded job before its terminal response.
  const work = page.getByRole('region', { name: 'Review captured Work Orders' });
  await visible(
    work.getByRole('heading', { name: 'UTLN-TEST · quantity 3', exact: true }),
  ).toBeVisible();
  await components.getByRole('button', { name: 'Add component COMP', exact: true }).click();
  await visible(
    page.getByRole('spinbutton', { name: 'Quantity for COMP', exact: true }),
  ).toHaveValue('30');
  await visible(work).toContainText('2 packets in the order shown');
  await page.getByRole('button', { name: 'Remove UTLN-TEST', exact: true }).click();
  await visible(
    work.getByRole('heading', { name: 'COMP · quantity 30', exact: true }),
  ).toBeVisible();
  await visible(work).toContainText('1 packet in the order shown');
  await visible(work).toContainText('Drawing 1: 1 page(s)');
  await work.getByRole('button', { name: 'Generate retained PDFs', exact: true }).click();
  const packets = page.getByRole('region', { name: 'Generated Work Order PDFs' });
  await visible(
    packets.getByRole('button', { name: 'View combined PDF', exact: true }),
  ).toBeEnabled();
  await openServiceWorkflow(page, 'Book Builder');
  await visible(
    page.getByRole('searchbox', { name: 'Find by order, customer or part' }),
  ).toBeVisible();
  // The synthetic fixture has no approved checklist template or renderer.
  const options = page.getByRole('button', { name: 'Book options', exact: true });
  await options.click();
  await page.getByRole('checkbox', { name: 'Production checklist', exact: true }).uncheck();
  await page.getByLabel('Force WO for part numbers', { exact: true }).fill(missingDrawing);
  await options.click();
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }).check();
  const review = page.getByRole('region', { name: 'Reviewed units' });
  await visible(review.getByRole('heading', { name: 'UTLN-TEST', exact: true })).toBeVisible();
  const omissions = review.locator('p').filter({ hasText: 'Missing drawings:' });
  await visible(omissions).toHaveText('Missing drawings: ' + missingDrawing);
  const accept = review.getByRole('checkbox', { name: 'I accept these warnings', exact: true });
  const build = review.getByRole('button', { name: 'Build PDF', exact: true });
  await visible(accept).toBeVisible();
  await visible(accept).not.toBeChecked();
  await visible(build).toBeDisabled();
  await accept.check();
  await visible(accept).toBeChecked();
  await visible(build).toBeEnabled();
  await accept.uncheck();
  await visible(build).toBeDisabled();
  await accept.check();
  await visible(build).toBeEnabled();
  await build.click();
  const book = page.getByRole('region', { name: 'Generated Book PDF' });
  await visible(book.getByRole('button', { name: 'Save PDF', exact: true })).toBeEnabled();
}

let browser;
try {
  const context = await worker.start();
  if (context?.mode !== 'practice' || !context.enrolled || !context.instanceId) {
    throw new Error('Expected an enrolled practice context');
  }
  const checks = new PilotChecks(context.instanceId, worker.invoke);
  browser = await chromium.launch({
    timeout: 90_000,
    headless: true,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  await bounded(
    Promise.race([exercise(browser, context, checks), worker.failure]),
    900_000,
    'Workflow rehearsal deadline',
  );
  await bounded(browser.close(), 30_000, 'Browser shutdown deadline');
  browser = undefined;
  // After page teardown no more requests can start. On error we immediately
  // close stdin without awaiting any pending work.
  await bounded(Promise.all(pending), 90_000, 'Practice requests still pending');
  await checks.verify();
} catch (error) {
  worker.endInput();
  throw error;
} finally {
  try {
    if (browser) await bounded(browser.close(), 30_000, 'Browser shutdown deadline');
  } finally {
    await worker.stop();
  }
}
console.log('Verified all five practice workflows, retained PDFs and database shutdown.');
