import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ControlledProblem } from './controlledClient';

const resources = import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : '/drawing-assets/';
GlobalWorkerOptions.workerSrc = worker;

function openPdf(bytes: Uint8Array<ArrayBuffer>) {
  return getDocument({
    data: bytes.slice(),
    cMapUrl: resources + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: resources + 'standard_fonts/',
    wasmUrl: resources + 'wasm/',
    iccUrl: resources + 'iccs/',
    stopAtErrors: true,
  });
}

export async function renderFirstPage(
  bytes: Uint8Array<ArrayBuffer>,
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const task = openPdf(bytes);
  const cancel = () => void task.destroy().catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    signal.throwIfAborted();
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(420 / base.width, 240 / base.height) });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    page.cleanup();
  } finally {
    signal.removeEventListener('abort', cancel);
    await task.destroy().catch(() => {});
  }
}

// Render every page on a private print surface. Do not print the currently
// visible canvas alone or navigate a webview to active PDF content.
export async function renderControlledPdf(
  bytes: Uint8Array<ArrayBuffer>,
  pages: HTMLCanvasElement[],
  signal: AbortSignal,
) {
  const task = openPdf(bytes);
  const cancel = () => void task.destroy().catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const pdf = await task.promise;
    if (pdf.numPages !== pages.length || !pages.length || pages.length > 64) throw new Error();
    const pixels = Math.min(3_500_000, Math.floor(24_000_000 / pages.length));
    for (const [index, canvas] of pages.entries()) {
      signal.throwIfAborted();
      const page = await pdf.getPage(index + 1);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(
        3,
        4096 / Math.max(base.width, base.height),
        Math.sqrt(pixels / (base.width * base.height)),
      );
      const viewport = page.getViewport({ scale });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport }).promise;
      page.cleanup();
    }
  } catch {
    throw new ControlledProblem(
      'Could not prepare every PDF page. Download the verified original to print it.',
    );
  } finally {
    signal.removeEventListener('abort', cancel);
    await task.destroy().catch(() => {});
  }
}
