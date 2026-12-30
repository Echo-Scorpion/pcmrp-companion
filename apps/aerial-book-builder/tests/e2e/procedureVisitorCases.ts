import { readFile } from 'node:fs/promises';
import { localeCodes } from '../../src/localization/locales';
import { visitorLabels } from '../../src/service/postedGuides/labels';
import { expect, test } from '@playwright/test';
import type { ProceduresResponse } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import { verifyVisitorCodes } from './procedureVisitorHandoff';

export const grids = {
  steps: [
    '1111111010111010111100110011001111111',
    '1000001001101100001100001110101000001',
    '1011101010100111110001111111101011101',
    '1011101001010110011101001110001011101',
    '1011101001011110111001001110101011101',
    '1000001011111100000000000000101000001',
    '1111111010101010101010101010101111111',
    '0000000000100101101010110011000000000',
    '1010001100010100111111001101100100101',
    '1110110001001110101000001000100100011',
    '1000011110100110110101010101000010101',
    '1101100111101111100000000010010001000',
    '0101111000001010001100110001001101101',
    '0010110011100001110110110011101101000',
    '0111101011100101100101110111111001101',
    '0011010110111110010100101010110111010',
    '1101011101000111010111011100101110011',
    '0111100001111000010010001100100100011',
    '0100111011000001000101010111011010101',
    '1000110111001110001000000000010001000',
    '0111001011011111001100111001101101110',
    '1111100011001101100110111001101000000',
    '0100001011110011011101111111011001101',
    '1111100010001010101110101010010111010',
    '1111001011011001111011001101101110000',
    '0001100011011010101010001000100100001',
    '1101111110101000101100110111000010101',
    '0011000011010011101000100010001001011',
    '1110001000000010100110111001111111110',
    '0000000011001101111110011000100010011',
    '1111111010010101100111111110101010011',
    '1000001001000010110000100011100010011',
    '1011101000110011010111011101111110011',
    '1011101000101100000011001101010010000',
    '1011101011101011001100010100100110101',
    '1000001000100100001000100010000011000',
    '1111111011000001000100010000101101101',
  ],
  pdf: [
    '1111111011000110001101000010101111111',
    '1000001000110010100010000000101000001',
    '1011101001111100011111110001101011101',
    '1011101010101100101100111111101011101',
    '1011101011011000101000111111001011101',
    '1000001010111111101110001110101000001',
    '1111111010101010101010101010101111111',
    '0000000010010001011011000010100000000',
    '1000101110100111001100111100011111001',
    '1011010101001010100110000110101010010',
    '1011101010000100111011011011001100100',
    '0100110100101000010001110011100000110',
    '0111101011111011011101000000111100011',
    '0100010001011100111000111101100011001',
    '1100101001111011001011111001110111100',
    '1111100101110001000101011011000110100',
    '0010001011010001100110101101011111101',
    '0010110100001000011100000010101010010',
    '1010101100100111001101011001010100100',
    '0111100010011011111111110001100000110',
    '0001101000101100111001001000011100000',
    '0010010011100011001000110111100110001',
    '0011101010001001110011110001010111100',
    '1011000011111110011111011011100110100',
    '0011111110000110001010111100011111101',
    '1100100111110010100110000110101010000',
    '0010001010010100100010111001001100100',
    '0011110101101110011001010011111000100',
    '1100101100111111010111001000111110000',
    '0000000010001101110000010110100010001',
    '1111111011010101101001110000101010000',
    '1000001001001011000001010010100011100',
    '1011101011011100100110101100111111101',
    '1011101000101010001101000011011100001',
    '1011101000010011010010011010101000100',
    '1000001000110101110001010011110010110',
    '1111111011110100010101100001011100011',
  ],
  folder: [
    '1111111001010010101011100110001111111',
    '1000001010101010011111011011101000001',
    '1011101000011011100010101010101011101',
    '1011101001010010101100011011001011101',
    '1011101010110110011100011011101011101',
    '1000001001001011101101010101101000001',
    '1111111010101010101010101010101111111',
    '0000000000100111100111100110000000000',
    '1010101000010001000010011000100010010',
    '0010100010001011010111011101110001001',
    '0111011010010010000000000000010111111',
    '1010000100010001010101010111000100010',
    '1011101010010100111001100100011000111',
    '1100100010110100110011100110111000010',
    '1001101010100100101000100010101100111',
    '1100010111110101111001111111100010000',
    '0111111101001100101010001001111011010',
    '0000010110111011101111011001110001001',
    '0001111010100001110000000010001111111',
    '1001010110010110111101010101000100010',
    '0110001000100101111001101100111000100',
    '1011100100001000100011101100111101001',
    '0111111101110110110000101010001100101',
    '1100110000110101100011111111000010011',
    '0001001110010111000110011000111011001',
    '0000100100100011010111011101110001011',
    '1011011100100000011001100010010111111',
    '0100100011000101011101110111011100010',
    '1010111100101100110011101100111110110',
    '0000000010010000110011001101100011001',
    '1111111001000100001010101011101011011',
    '1000001001100010111101110110100011000',
    '1011101010011011101010001000111111011',
    '1011101001101011111110011000000111010',
    '1011101010011101110001000001110011111',
    '1000001001100110110101110111010110010',
    '1111111011100101110001000101111000111',
  ],
};
test(
  'Posted guides · publish deliberately, recheck at print and revoke a private link @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page, browser }, info) => {
    const base = leanGuideHandler();
    const origin = 'https://manuals.example:8443';
    const token = 'A'.repeat(32);
    const link = (kind: keyof typeof grids) => ({
      url: origin + '/posted/#' + kind + '=' + token,
      grid: grids[kind],
    });
    const expiry = '2099-01-01T00:00:00Z';
    let version = 0,
      active = false,
      printable = true;
    const actions: string[] = [];
    await pilotFor(page, ['procedures']);
    await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
      const { expected_context: context, ...q } = JSON.parse(raw);
      const reply = (values: object) => ({
        status: 200,
        data: { contract: 'companion-v1', context, ...values },
      });
      if (path === '/lean/sop-posts') {
        expect(q.procedure_id).toBe('INS-10');
        return reply({
          version: String(version),
          origin,
          active,
          available: true,
          revision: '3',
          protected: active,
          token: active ? token : null,
          links: active ? { steps: link('steps'), ...(printable ? { pdf: link('pdf') } : {}) } : {},
          expires_at: active ? expiry : null,
        });
      }
      if (path === '/lean/sop-post') {
        expect(id).toBeTruthy();
        expect(q.confirmed).toBe(true);
        expect(q.expected_version).toBe(String(version));
        expect(q.procedure_id).toBe('INS-10');
        active = q.action === 'publish';
        if (active) {
          expect(q.password).toHaveLength(20);
          expect(q.revision).toBe('3');
        } else expect(q.password).toBeUndefined();
        actions.push(q.action);
        return reply({
          reference: 'INS-10',
          outcome: 'sop_configured',
          revision: String(++version),
        });
      }
      return base(path, raw, id);
    });
    await home(page);
    await page.evaluate(() => {
      window.print = () => {
        sessionStorage.setItem('registered-print', 'yes');
      };
    });
    await nav(page, 'Procedures').click();
    const area = page.locator('.lean-area');
    await button(area, 'Verify clip spacing').click();
    await button(area, 'Visitor links').click();
    const panel = area.getByRole('dialog', { name: 'Visitor links' });
    await button(panel, 'Create visitor links').click();
    await panel.getByLabel(/Visitor password/).fill('y'.repeat(20));
    const publish = button(panel, 'Confirm sharing');
    await expect(publish).toBeDisabled();
    await panel.getByRole('checkbox', { name: /I approve visitor access/ }).check();
    expect(actions).toHaveLength(0);
    await publish.click();
    await expect(panel.getByRole('img')).toHaveCount(2);
    await expect(panel).not.toContainText('y'.repeat(20));
    expect(actions).toEqual(['publish']);
    await panel.screenshot({ path: info.outputPath('visitor-codes.png') });
    await verifyVisitorCodes(browser, panel);
    printable = false;
    const pdf = panel.getByRole('region', { name: 'Live PDF' });
    await button(pdf, 'Print QR label').click();
    await expect(pdf.getByRole('alert')).toContainText('access changed');
    expect(await page.evaluate(() => sessionStorage.getItem('registered-print'))).toBeNull();
    await button(panel, 'Refresh').click();
    await expect(pdf).toHaveCount(0);
    await button(panel, 'Revoke access').click();
    await panel.getByLabel(/Block these links/).check();
    await button(panel, 'Revoke links now').click();
    await expect(panel).toContainText('Visitor access revoked');
    await expect(panel.getByRole('img')).toHaveCount(0);
    expect(actions).toEqual(['publish', 'revoke']);
  },
);

test(
  'Posted guides · Spanish consent distinguishes a guide from a folder before sharing @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page }) => {
    await pilotFor(page, ['procedures']);
    const base = leanGuideHandler();
    const folder = 'Inspección';
    let writes = 0;
    let reason: string | null = null;
    await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
      const query = JSON.parse(raw);
      if (path === '/lean/sop-post') {
        writes++;
        return { status: 409, data: { error: 'stale_lean' } };
      }
      if (path === '/lean/sop-posts') {
        expect(query.folder ?? query.procedure_id).toBe(query.folder ? folder : 'INS-10');
        return {
          status: 200,
          data: {
            contract: 'companion-v1',
            context: query.expected_context,
            origin: 'https://manuals.example:8443',
            version: '0',
            revision: query.folder ? null : '3',
            count: query.folder ? 1 : 0,
            available: !reason,
            reason,
            active: false,
            protected: false,
            links: {},
          },
        };
      }
      const result = base(path, raw, id);
      if (path === '/lean/procedures' && query.directory) {
        const data = result.data as ProceduresResponse;
        data.items[0].folder = folder;
        data.folder_codes = { 'FOLDER/1234567890ABCDEF1234': folder };
      }
      return result;
    });
    await home(page);
    await nav(page, 'Procedures').click();
    const area = page.locator('.lean-area');
    await button(area, 'Verify clip spacing').click();
    await page.locator('.workspace-nav .workspace-language select').selectOption('es');
    await button(area, 'Enlaces para visitantes').click();
    const panel = area.getByRole('dialog', { name: 'Enlaces para visitantes' });
    await expect(panel).toContainText('INS-10 · Revisión aprobada 3');
    await button(panel, 'Crear enlaces para visitantes').click();
    await expect(panel.getByLabel('Días hasta el vencimiento')).toHaveValue('30');
    const protect = panel.getByRole('checkbox', { name: 'Exigir una contraseña' });
    const password = panel.getByLabel(/Contraseña para visitantes · de 15 a 128 caracteres/);
    const consent = panel.getByRole('checkbox', {
      name: 'Autorizo a los visitantes a consultar los pasos, imágenes, videos y PDF disponibles de la versión aprobada actual y de futuras versiones aprobadas sin iniciar sesión como empleados.',
      exact: true,
    });
    const confirm = button(panel, 'Confirmar y compartir');
    await expect(protect).toBeChecked();
    await expect(password).toBeVisible();
    await expect(consent).not.toBeChecked();
    await expect(confirm).toBeDisabled();
    await consent.check();
    await expect(confirm).toBeDisabled();
    await protect.uncheck();
    await expect(password).toHaveCount(0);
    await expect(panel).toContainText(
      'Cualquier persona que reciba el enlace y pueda acceder al sitio tendrá acceso.',
    );
    await expect(consent).not.toBeChecked();
    await expect(confirm).toBeDisabled();
    await consent.check();
    await expect(confirm).toBeEnabled();
    await protect.check();
    await expect(consent).not.toBeChecked();
    await expect(confirm).toBeDisabled();
    await button(panel, 'Cancelar').click();

    for (const unavailable of [
      'Choose a standalone approved procedure without linked steps, private sources, active holds or restricted tags.',
      'Choose a released procedure with no holds, private sources, restricted tags or changed links.',
    ]) {
      reason = unavailable;
      await button(panel, 'Actualizar').click();
      await expect(panel).toContainText(
        'Elige un procedimiento aprobado e independiente, sin pasos vinculados, fuentes privadas, bloqueos activos ni etiquetas restringidas.',
      );
      await expect(button(panel, 'Crear enlaces para visitantes')).toHaveCount(0);
    }
    reason = 'Extra information from the site';
    await button(panel, 'Actualizar').click();
    await expect(panel).toContainText(reason);
    await button(panel, 'Cerrar los enlaces para visitantes').click();

    reason = null;
    await button(area, 'Volver').click();
    await button(area, 'Explorar carpetas').click();
    await button(area.getByRole('navigation', { name: 'Lista de carpetas' }), folder).click();
    await button(area, 'Enlaces para visitantes').click();
    await expect(panel).toContainText('Carpeta y subcarpetas');
    await button(panel, 'Crear enlaces para visitantes').click();
    await expect(
      panel.getByRole('checkbox', {
        name: 'Autorizo compartir la lista de guías publicadas en esta carpeta y sus subcarpetas sin exigir que los visitantes inicien sesión como empleados.',
        exact: true,
      }),
    ).not.toBeChecked();
    await expect(consent).toHaveCount(0);
    await expect(confirm).toBeDisabled();
    await button(panel, 'Cerrar los enlaces para visitantes').click();
    expect(writes).toBe(0);
  },
);

test(
  'Posted guides · every interface language fits the sharing warning and choices without publishing @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page }) => {
    test.setTimeout(180000);
    await pilotFor(page, ['procedures']);
    const base = leanGuideHandler();
    let writes = 0;
    await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
      if (path === '/lean/sop-post') {
        writes++;
        return { status: 409, data: { error: 'stale_lean' } };
      }
      if (path !== '/lean/sop-posts') return base(path, raw, id);
      return {
        status: 200,
        data: {
          contract: 'companion-v1',
          context: JSON.parse(raw).expected_context,
          origin: 'https://manuals.example:8443',
          version: '0',
          revision: '3',
          count: 0,
          available: true,
          active: false,
          protected: false,
          links: {},
        },
      };
    });
    await home(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await nav(page, 'Procedures').click();
    const area = page.locator('.lean-area');
    await button(area, 'Verify clip spacing').click();
    for (const code of localeCodes) {
      const words: Record<string, string> =
        code === 'en'
          ? {}
          : code === 'es'
            ? visitorLabels
            : JSON.parse(await readFile('src/localization/procedures/' + code + '.json', 'utf8'));
      const label = (english: keyof typeof visitorLabels) =>
        code === 'en' ? english : words[english];
      await page.locator('.workspace-nav .workspace-language select').selectOption(code);
      await expect(page.locator('.workspace-shell')).toHaveAttribute('lang', code);
      await button(area, label('Visitor links')).click();
      const panel = area.getByRole('dialog', { name: label('Visitor links'), exact: true });
      await expect(panel).toHaveCSS('direction', code === 'ar' ? 'rtl' : 'ltr');
      await button(panel, label('Create visitor links')).click();
      const protect = panel.getByRole('checkbox', {
        name: label('Require a password'),
        exact: true,
      });
      const confirm = button(panel, label('Confirm sharing'));
      const overflow = () =>
        panel.evaluate((node) =>
          [node, ...node.querySelectorAll('button,.visitor-choice,.lean-caution')]
            .filter((item) => item.clientWidth > 0 && item.scrollWidth > item.clientWidth + 1)
            .map((item) => item.tagName + ': ' + item.textContent?.trim().slice(0, 70)),
        );
      await expect(protect).toBeChecked();
      await expect(confirm).toBeDisabled();
      expect(await overflow(), code).toEqual([]);
      await protect.uncheck();
      await expect(panel).toContainText(
        label('Anyone who gets the link and can reach the site will have access.'),
      );
      await expect(confirm).toBeDisabled();
      expect(await overflow(), code).toEqual([]);
      await button(panel, label('Close visitor links')).click();
      await expect(panel).toHaveCount(0);
    }
    expect(writes).toBe(0);
  },
);

test('Posted guides · a supervisor without administrator access sees no publishing control @unattended', async ({
  page,
}) => {
  await pilotFor(page, ['procedures']);
  const base = leanGuideHandler();
  let calls = 0;
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    if (path.startsWith('/lean/sop-post')) calls++;
    return base(path, raw, id);
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Verify clip spacing').click();
  await expect(button(area, 'Print preview')).toBeVisible();
  await expect(button(area, 'Visitor links')).toHaveCount(0);
  expect(calls).toBe(0);
});
