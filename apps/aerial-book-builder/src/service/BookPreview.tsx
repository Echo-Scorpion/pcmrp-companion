import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
} from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { readBookPreview } from './bookChecklist';
import type { ReportSelection } from './reportFiles';

type View = {
  group: number | null;
  range: { start: number; end: number } | null;
  serial: string;
  repeated: boolean;
  zoom: string;
  onZoom: (zoom: string) => void;
};

type Props = View & {
  selection: ReportSelection;
  onAccessLost: () => void;
};

export default function BookPreview({ selection, onAccessLost, ...view }: Props) {
  const { context, job_id, artifact } = selection;
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let task: PDFDocumentLoadingTask | undefined;
    async function open() {
      const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist');
      const data = await readBookPreview({ context, job_id, artifact }, signal, onAccessLost);
      signal.throwIfAborted();
      GlobalWorkerOptions.workerSrc = worker;
      const resources = import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : '/drawing-assets/';
      task = getDocument({
        data,
        cMapUrl: resources + 'cmaps/',
        cMapPacked: true,
        standardFontDataUrl: resources + 'standard_fonts/',
        wasmUrl: resources + 'wasm/',
        iccUrl: resources + 'iccs/',
      });
      const document = await task.promise;
      if (document.numPages !== artifact.page_count) throw new Error('Page count differs.');
      if (!signal.aborted) setPdf(document);
    }
    void open().catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => {
      controller.abort();
      void task?.destroy().catch(() => {});
    };
  }, [context, job_id, artifact, onAccessLost]);

  if (failed)
    return (
      <p className="book-preview-message" role="alert">
        Could not verify or display the original PDF. Close the preview and reopen this Book from
        Book history.
      </p>
    );
  if (!pdf)
    return (
      <p className="book-preview-message" role="status">
        Checking the original PDF…
      </p>
    );
  return <Reader key={`${view.serial}:${view.range?.start}`} pdf={pdf} {...view} />;
}

// Older combined Books have section names but no page ranges. Locate a text match
// only, never infer an end page or an attachment boundary from the next serial.
async function findChecklist(
  pdf: PDFDocumentProxy,
  serial: string,
  start: number,
  signal: AbortSignal,
) {
  const token = serial.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exact = new RegExp(`(?:^|[^\\p{L}\\p{N}_.-])${token}(?=$|[^\\p{L}\\p{N}_.-])`, 'iu');
  for (let number = start; number <= pdf.numPages; number++) {
    signal.throwIfAborted();
    const page = await pdf.getPage(number);
    signal.throwIfAborted();
    const { items } = await page.getTextContent();
    signal.throwIfAborted();
    // Text runs can change font or style midway through a serial.
    const text = items
      .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
      .join('');
    if (/\bcheck[\s-]*list\b/i.test(text) && exact.test(text)) return number;
  }
  return null;
}

const searchMessages = {
  finding: 'Looking for the checklist and serial number…',
  next: 'Looking for another match…',
  matched: 'Text match. Check the serial number on this page.',
  last: 'No further matches. Browse the original Book pages.',
  missing: 'No matching text. Browse the original Book pages.',
  failed: 'Text search unavailable. Browse the original Book pages.',
  manual: 'Browsing the original Book pages.',
};

function Reader({
  pdf,
  group,
  range,
  serial,
  repeated,
  zoom,
  onZoom,
}: View & { pdf: PDFDocumentProxy }) {
  const [page, setPage] = useState(range?.start ?? 1);
  const [search, setSearch] = useState<keyof typeof searchMessages>(
    group || range || repeated ? 'manual' : 'finding',
  );
  const searching = search === 'finding' || search === 'next';
  const hasMore = search === 'matched' && page < pdf.numPages;
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    if (!searching) return;
    const controller = new AbortController();
    const { signal } = controller;
    void findChecklist(pdf, serial, search === 'next' ? page + 1 : 1, signal).then(
      (result) => {
        if (signal.aborted) return;
        if (result) setPage(result);
        setSearch(result ? 'matched' : search === 'next' ? 'last' : 'missing');
      },
      () => {
        if (!signal.aborted) setSearch('failed');
      },
    );
    return () => controller.abort();
  }, [pdf, serial, page, search, searching]);

  function goTo(number: number) {
    if (number === page) return;
    setSearch('manual');
    setPage(number);
  }

  useEffect(() => {
    const element = viewport.current!;
    const observer = new ResizeObserver(([entry]) => {
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    viewport.current?.scrollTo(0, 0);
  }, [page, zoom]);

  return (
    <>
      <div className="book-preview-tools">
        <div>
          <button
            type="button"
            className="book-btn"
            aria-label="Previous page"
            disabled={page === 1}
            onClick={() => goTo(page - 1)}
          >
            <ChevronLeft size={17} aria-hidden="true" />
          </button>
          <label>
            Page
            <input
              key={page}
              className="book-input"
              type="number"
              min={1}
              max={pdf.numPages}
              defaultValue={page}
              aria-label="Page number"
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
              onBlur={({ currentTarget }) => {
                if (currentTarget.value && currentTarget.validity.valid)
                  goTo(currentTarget.valueAsNumber);
                else currentTarget.value = String(page);
              }}
            />
            of {pdf.numPages}
          </label>
          <button
            type="button"
            className="book-btn"
            aria-label="Next page"
            disabled={page === pdf.numPages}
            onClick={() => goTo(page + 1)}
          >
            <ChevronRight size={17} aria-hidden="true" />
          </button>
        </div>
        <select
          aria-label="Zoom"
          className="book-input"
          value={zoom}
          onChange={(event) => onZoom(event.target.value)}
        >
          <option value="width">Fit width</option>
          <option value="page">Fit page</option>
          {[75, 100, 125, 150, 200, 300].map((percent) => (
            <option key={percent} value={percent}>
              {percent}%
            </option>
          ))}
        </select>
      </div>
      {range && (
        <div className="book-preview-search">
          <p role="status">
            {page < range.start || page > range.end
              ? 'Outside the selected checklist.'
              : range.start === range.end
                ? `Checklist on page ${range.start}.`
                : `Checklist and any audit sheets on pages ${range.start}–${range.end}.`}
          </p>
          {page !== range.start && (
            <button type="button" className="book-text-btn" onClick={() => goTo(range.start)}>
              Return to checklist
            </button>
          )}
        </div>
      )}
      {!group && !range && (
        <div className="book-preview-search">
          <p role="status">
            {repeated && 'This serial repeats. Verify the order on the original pages. '}
            {searchMessages[search]}
          </p>
          <button
            type="button"
            className="book-text-btn"
            onClick={() => setSearch(searching ? 'manual' : hasMore ? 'next' : 'finding')}
          >
            {searching ? 'Stop search' : hasMore ? 'Next match' : 'Find checklist'}
          </button>
        </div>
      )}
      <div
        className="book-preview-paper"
        ref={viewport}
        tabIndex={0}
        role="region"
        aria-label="PDF pages"
        aria-keyshortcuts="PageUp PageDown"
        onKeyDown={(event) => {
          if (searching || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          // Leave scrolling within a zoomed page to the browser.
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
          if (event.key === 'PageUp' && scrollTop <= 0 && page > 1) {
            event.preventDefault();
            goTo(page - 1);
          } else if (
            event.key === 'PageDown' &&
            scrollTop + clientHeight >= scrollHeight - 1 &&
            page < pdf.numPages
          ) {
            event.preventDefault();
            goTo(page + 1);
          }
        }}
      >
        {!searching && size.width > 0 && size.height > 0 && (
          <Sheet
            key={`${page}:${zoom}:${size.width}:${size.height}`}
            pdf={pdf}
            page={page}
            zoom={zoom}
            size={size}
            label={`${group ? 'Group ' + group : 'Book'}, page ${page} of ${pdf.numPages}`}
          />
        )}
      </div>
    </>
  );
}

function Sheet({
  pdf,
  page,
  label,
  zoom,
  size,
}: {
  pdf: PDFDocumentProxy;
  page: number;
  label: string;
  zoom: string;
  size: { width: number; height: number };
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  useEffect(() => {
    let active = true;
    let task: RenderTask | undefined;
    let sheet: PDFPageProxy | undefined;
    const element = canvas.current!;
    async function paint() {
      sheet = await pdf.getPage(page);
      if (!active) return;
      const base = sheet.getViewport({ scale: 1 });
      const width = size.width / base.width;
      const scale =
        zoom === 'page'
          ? Math.min(width, size.height / base.height)
          : zoom === 'width'
            ? width
            : (Number(zoom) / 100) * (96 / 72);
      const viewport = sheet.getViewport({ scale });
      // Keep a single page in memory, with the same raster limits as Drawing preview.
      const density = Math.min(
        window.devicePixelRatio || 1,
        2,
        8192 / Math.max(viewport.width, viewport.height),
        Math.sqrt(16_000_000 / (viewport.width * viewport.height)),
      );
      element.width = Math.max(1, Math.floor(viewport.width * density));
      element.height = Math.max(1, Math.floor(viewport.height * density));
      element.style.width = Math.floor(viewport.width) + 'px';
      element.style.height = Math.floor(viewport.height) + 'px';
      task = sheet.render({ canvas: element, viewport, transform: [density, 0, 0, density, 0, 0] });
      await task.promise;
      if (active) setStatus('ready');
    }
    void paint().catch(() => {
      if (active) setStatus('failed');
    });
    return () => {
      active = false;
      task?.cancel();
      sheet?.cleanup();
    };
  }, [pdf, page, size, zoom]);

  return (
    <>
      {status === 'loading' && <p role="status">Loading {label}…</p>}
      {status === 'failed' && (
        <p role="alert">Could not display {label}. Check the original PDF.</p>
      )}
      <canvas ref={canvas} role="img" aria-label={label} hidden={status !== 'ready'} />
    </>
  );
}
