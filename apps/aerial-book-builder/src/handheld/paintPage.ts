import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = worker;

// Display a single verified page. Keep controls and download checks with the owning reader.
export async function paintPage(
  bytes: Uint8Array<ArrayBuffer>,
  canvas: HTMLCanvasElement,
  page: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const task = getDocument({
    data: bytes.slice(),
    enableXfa: false,
    stopAtErrors: true,
    useSystemFonts: true,
  });
  const stop = () => void task.destroy().catch(() => {});
  signal.addEventListener('abort', stop, { once: true });
  try {
    const file = await task.promise;
    signal.throwIfAborted();
    const sheet = await file.getPage(page);
    signal.throwIfAborted();
    const raw = sheet.getViewport({ scale: 1 });
    if (!Number.isFinite(raw.width * raw.height) || raw.width <= 0 || raw.height <= 0)
      throw Error();
    const scale = Math.min(
      2.2,
      1600 / raw.width,
      4096 / raw.height,
      Math.sqrt(5_000_000 / (raw.width * raw.height)),
    );
    const viewport = sheet.getViewport({ scale });
    if (viewport.width < 1 || viewport.height < 1) throw Error();
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await sheet.render({ canvas, viewport }).promise;
    signal.throwIfAborted();
    return file.numPages;
  } finally {
    signal.removeEventListener('abort', stop);
    if (!signal.aborted) await task.destroy().catch(() => {});
  }
}
