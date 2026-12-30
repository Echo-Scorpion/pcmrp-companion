import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

// Retired pages are not compiled into the current app. Exercise only specific
// reviewed blobs from the accepted baseline, without a checkout or a fetch.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const accepted = 'e15644478bd32e53d218bb40d14032e7cf936ce3';
const charts = {
  corner: '3d9e17904f25d37e1bfa90c03fc2b65f651a863e',
  rounded: 'c9223f14b631296ccf95abb2f74c6503df7d2799',
  nearChild: 'dbcfe02440edb1a52013cc6c0699f9ec49ffe908',
  nearParent: '4bae5aac660275f4c07ec2ca9d82d84bc0d525b7',
} as const;
export type ChartVersion = keyof typeof charts;

export function priorChart(version: ChartVersion) {
  const path = 'src/pages/schedule/WorkBreakdown.tsx';
  return readFiles([path], charts[version])[path];
}
const history = {
  cwd: root,
  windowsHide: true,
  env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  timeout: 20_000,
  stdio: 'pipe' as const,
};
export function hasBaseline() {
  try {
    execFileSync(
      'git',
      ['--no-replace-objects', 'cat-file', '-e', accepted + '^{commit}'],
      history,
    );
    return true;
  } catch {
    return false;
  }
}

export function archivedFiles(paths: string[], revision = accepted) {
  // Older examples may need the original component before its final redesign.
  // Only a full, local commit ID can select the reviewed snapshot.
  if (!/^[0-9a-f]{40}$/.test(revision)) throw Error('Expected a full historical revision');
  return readFiles(paths, revision);
}

function readFiles(paths: string[], revision: string) {
  for (const path of paths) {
    if (['public/fonts/Manrope-Variable.woff2', 'src/assets/UTEM-Badge-Black.svg'].includes(path))
      continue;
    if (!/^src\/[\w/.-]+\.(?:tsx?|css)$/.test(path) || path.includes('..')) throw Error(path);
  }
  // A single local process for the complete closure, including the original
  // vector mark and font. Do not add an asset path to the running server.
  const data = execFileSync('git', ['--no-replace-objects', 'cat-file', '--batch'], {
    ...history,
    maxBuffer: 4 * 1024 * 1024,
    input: paths.map((path) => revision + ':apps/aerial-book-builder/' + path + '\n').join(''),
  });
  let offset = 0;
  const entries: Record<string, string> = {};
  for (const path of paths) {
    const end = data.indexOf(10, offset);
    const header = data.subarray(offset, end).toString();
    const match = /^[0-9a-f]{40} blob (\d+)$/.exec(header);
    if (!match) throw Error('Missing reviewed historical source: ' + path);
    const size = Number(match[1]);
    const blob = data.subarray(end + 1, end + 1 + size);
    if (blob.length !== size || data[end + 1 + size] !== 10) throw Error('Truncated ' + path);
    entries[path] = blob.toString(/\.(svg|woff2)$/.test(path) ? 'base64' : 'utf8');
    offset = end + size + 2;
  }
  return entries;
}
export function original(file: string) {
  return archivedFiles([file])[file];
}

export type Example = { script: string; style: string };
export async function buildExample(
  entry: string,
  sources: Record<string, string>,
  substitutes: Record<string, string>,
): Promise<Example> {
  const { build } = await import('vite');
  const base = root.replaceAll('\\', '/') + '/tests/e2e/historical/';
  const files: Record<string, string> = {
    [base + 'demo.tsx']: entry,
    ...Object.fromEntries(Object.entries(sources).map(([f, s]) => [base + f, s])),
  };
  const redirects = new Map<string, string>();
  for (const [name, implementation] of Object.entries(substitutes)) {
    const id = base + 'stand-in-' + redirects.size + '.tsx';
    files[id] = implementation;
    redirects.set(name, id);
  }
  const output = await build({
    configFile: false,
    root,
    envFile: false,
    publicDir: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"production"' },
    esbuild: { jsx: 'automatic' },
    plugins: [
      {
        name: 'archived-example',
        enforce: 'pre',
        resolveId(id, importer) {
          if (Object.hasOwn(files, id)) return id;
          if (!importer?.startsWith(base)) return;
          const replacement = redirects.get(id);
          if (replacement) return replacement;
          if (id.startsWith('.')) {
            const target = resolve(dirname(importer), id).replaceAll('\\', '/');
            for (const suffix of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
              if (Object.hasOwn(files, target + suffix)) return target + suffix;
            }
            throw Error('Missing historical module ' + id + ' in ' + importer.slice(base.length));
          }
          if (id.startsWith('@tauri-apps/'))
            throw Error('Native module in the detached example: ' + id);
        },
        load(id) {
          if (Object.hasOwn(files, id)) return files[id];
        },
      },
    ],
    build: {
      write: false,
      emptyOutDir: false,
      minify: false,
      cssCodeSplit: false,
      reportCompressedSize: false,
      rollupOptions: {
        input: base + 'demo.tsx',
        output: { format: 'iife', inlineDynamicImports: true },
      },
    },
  });
  if (Array.isArray(output) || !('output' in output)) throw Error('Expected one test compilation');
  const script = output.output.find((e) => e.type === 'chunk' && e.isEntry);
  if (script?.type !== 'chunk') throw Error('Missing example');
  const css = output.output.find((e) => e.type === 'asset' && e.fileName.endsWith('.css'));
  return { script: script.code, style: css?.type === 'asset' ? String(css.source) : '' };
}

export async function mountExample(page: Page, example: Example, withStorage = false) {
  const content =
    '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div id="root"></div></body></html>';
  const address = 'http://companion.invalid/';
  await page.route('**/*', (route) =>
    route.request().url() === address && route.request().isNavigationRequest()
      ? route.fulfill({ contentType: 'text/html', body: content })
      : route.abort(),
  );
  if (withStorage) await page.goto(address);
  else await page.setContent(content);
  if (example.style) await page.addStyleTag({ content: example.style });
  await page.addScriptTag({ content: example.script });
}
