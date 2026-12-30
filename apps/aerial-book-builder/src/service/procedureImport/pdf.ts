import { UiFailure } from '../interfaceLanguage/issue';
import {
  getDocument,
  GlobalWorkerOptions,
  PasswordException,
  PermissionFlag,
  type PDFPageProxy,
} from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { imageFile } from '../procedureMediaStudio/render';
import type { SourcePart } from './source';

const resources = import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : '/drawing-assets/';
GlobalWorkerOptions.workerSrc = worker;

async function pagePhoto(page: PDFPageProxy, signal: AbortSignal) {
  const base = page.getViewport({ scale: 1 });
  const side = Math.max(base.width, base.height);
  if (!Number.isFinite(side) || side <= 0) throw Error();
  const viewport = page.getViewport({ scale: 1600 / side });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  if (!canvas.width || !canvas.height) throw Error();
  const task = page.render({ canvas, viewport, background: 'white' });
  const cancel = () => task.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await task.promise;
    signal.throwIfAborted();
    const file = await imageFile(
      { frame: canvas, width: canvas.width, height: canvas.height },
      [],
      signal,
    );
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 16384)
      binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return { mime: file.type as 'image/png' | 'image/jpeg', data: btoa(binary) };
  } finally {
    signal.removeEventListener('abort', cancel);
    canvas.width = canvas.height = 0;
  }
}

async function readPage(page: PDFPageProxy, signal: AbortSignal): Promise<SourcePart> {
  const part: SourcePart = { number: page.pageNumber, text: '' };
  try {
    const { items } = await page.getTextContent({ disableNormalization: true });
    // PDF.js supplies spacing and explicit line endings. Adding spaces between
    // every text item can split decimal values and part numbers.
    part.text = items
      .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
      .join('');
  } catch {
    signal.throwIfAborted();
    part.issue =
      'Text extraction failed. Transcribe this page from the image and verify it against the original.';
  }
  signal.throwIfAborted();
  try {
    part.photo = await pagePhoto(page, signal);
  } catch {
    signal.throwIfAborted();
    if (!part.text.trim())
      throw new UiFailure(
        'Could not read or render page {page}. Save a flattened PDF and try again.',
        { page: page.pageNumber },
      );
    part.issue =
      'The page image is unavailable. Compare the extracted text with the original before continuing.';
  }
  return part;
}

// Load only local bytes. The user sees flattened pixels and plain text, never
// a PDF viewer, interactive annotations, forms, embedded links or scripts.
export async function readPdf(
  file: File,
  signal: AbortSignal,
  progress: (page: number, pages: number) => void,
) {
  signal.throwIfAborted();
  const data = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const task = getDocument({
    data,
    cMapUrl: resources + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: resources + 'standard_fonts/',
    wasmUrl: resources + 'wasm/',
    iccUrl: resources + 'iccs/',
    stopAtErrors: true,
    enableXfa: false,
    maxImageSize: 25_000_000,
  });
  let closing: Promise<void> | undefined;
  const destroy = () => (closing ??= task.destroy().catch(() => {}));
  const cancel = () => void destroy();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const pdf = await task.promise.catch((reason: unknown) => {
      if (reason instanceof PasswordException)
        throw new UiFailure('This PDF needs a password. Choose an unlocked copy you may reuse.');
      throw new UiFailure('This PDF could not be opened. Check the file or export a new PDF.');
    });
    const permissions = await pdf.getPermissions();
    if (permissions && !permissions.has(PermissionFlag.COPY))
      throw new UiFailure('This PDF restricts copying. Choose a copy you may reuse.');
    if (pdf.numPages < 1 || pdf.numPages > 64)
      throw new UiFailure('Split this PDF into files of one to 64 pages each.');
    const pages: SourcePart[] = [];
    let length = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
      signal.throwIfAborted();
      progress(i, pdf.numPages);
      const page = await pdf.getPage(i);
      try {
        signal.throwIfAborted();
        const part = await readPage(page, signal);
        length += part.text.length;
        if (length > 300_000)
          throw new UiFailure('Split this PDF into files of up to 300,000 characters each.');
        pages.push(part);
      } finally {
        page.cleanup();
      }
    }
    return pages;
  } finally {
    signal.removeEventListener('abort', cancel);
    await destroy();
  }
}
