import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
  type RenderTask,
} from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = worker;
const resources = import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : '/drawing-assets/';

export type DrawingReadingPosition = { page: number; zoom: number; top: number; left: number };

export type PdfPreviewLabels = {
  preview: string;
  previous: string;
  next: string;
  zoomOut: string;
  fit: string;
  zoomIn: string;
  sheet: string;
  current: (page: number, pages: number | string) => string;
  page: (page: number) => string;
  fileError: string;
  pageError: string;
};

export default function DrawingPreview({
  encoded,
  kind = 'drawing',
  filename,
  reading,
  capture,
  onPageRendered,
  labels,
}: {
  encoded: string;
  kind?: 'drawing' | 'PDF';
  filename: string;
  reading?: DrawingReadingPosition;
  capture: Ref<() => DrawingReadingPosition>;
  onPageRendered?: (page: number, pageCount: number) => void;
  labels?: PdfPreviewLabels;
}) {
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(reading?.page ?? 1);
  const [zoom, setZoom] = useState(reading?.zoom ?? 1);
  const [width, setWidth] = useState(0);
  const [painted, setPainted] = useState(0);
  const [error, setError] = useState<'' | 'page' | 'file'>('');
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const initialScroll = useRef(reading);
  useImperativeHandle(
    capture,
    () => () => ({
      page,
      zoom,
      top: viewport.current?.scrollTop ?? 0,
      left: viewport.current?.scrollLeft ?? 0,
    }),
    [page, zoom],
  );
  useLayoutEffect(() => {
    const old = initialScroll.current;
    if (!old || !painted || !viewport.current) return;
    initialScroll.current = undefined;
    if (painted === old.page && zoom === old.zoom)
      viewport.current.scrollTo({ top: old.top, left: old.left });
  }, [painted, zoom]);

  useEffect(() => {
    let active = true;
    const decoded = atob(encoded);
    const bytes = new Uint8Array(decoded.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = decoded.charCodeAt(i);
    const task = getDocument({
      data: bytes,
      cMapUrl: resources + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: resources + 'standard_fonts/',
      wasmUrl: resources + 'wasm/',
      iccUrl: resources + 'iccs/',
    });
    void task.promise
      .then((pdf) => {
        if (active) {
          setPage((number) => Math.min(number, pdf.numPages));
          setDocument(pdf);
        }
      })
      .catch(() => {
        if (active) setError('file');
      });
    return () => {
      active = false;
      void task.destroy().catch(() => {});
    };
  }, [encoded]);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = canvas.current;
    if (!document || !element || !width) return;
    let active = true;
    let render: RenderTask | undefined;
    void document
      .getPage(page)
      .then(async (sheet) => {
        if (!active) return;
        const base = sheet.getViewport({ scale: 1 });
        const view = sheet.getViewport({ scale: (Math.max(50, width - 20) / base.width) * zoom });
        const density = Math.min(
          window.devicePixelRatio || 1,
          2,
          8192 / Math.max(view.width, view.height),
          Math.sqrt(16_000_000 / (view.width * view.height)),
        );
        element.width = Math.max(1, Math.floor(view.width * density));
        element.height = Math.max(1, Math.floor(view.height * density));
        element.style.width = Math.floor(view.width) + 'px';
        element.style.height = Math.floor(view.height) + 'px';
        render = sheet.render({
          canvas: element,
          viewport: view,
          transform: [density, 0, 0, density, 0, 0],
        });
        await render.promise;
        if (active) {
          setPainted(page);
          setError('');
          if (onPageRendered && element.isConnected && element.getClientRects().length)
            onPageRendered(page, document.numPages);
        }
      })
      .catch(() => {
        if (active) setError('page');
      });
    return () => {
      active = false;
      render?.cancel();
    };
  }, [document, page, width, zoom, onPageRendered]);

  return (
    <section
      className="drawing-preview"
      aria-label={labels?.preview ?? (kind === 'drawing' ? 'Drawing preview' : 'PDF preview')}
    >
      <div className="drawing-preview-tools">
        <button
          type="button"
          aria-label={labels?.previous ?? 'Previous ' + kind + ' page'}
          disabled={!document || page <= 1}
          onClick={() => setPage(page - 1)}
        >
          <ChevronLeft size={16} />
        </button>
        <span>
          {labels?.current(page, document?.numPages ?? '…') ??
            `Page ${page} of ${document?.numPages ?? '…'}`}
        </span>
        <button
          type="button"
          aria-label={labels?.next ?? 'Next ' + kind + ' page'}
          disabled={!document || page >= document.numPages}
          onClick={() => setPage(page + 1)}
        >
          <ChevronRight size={16} />
        </button>
        <button
          className="ml-auto"
          type="button"
          aria-label={labels?.zoomOut ?? 'Zoom out'}
          disabled={zoom <= 0.5}
          onClick={() => setZoom(zoom - 0.25)}
        >
          <ZoomOut size={16} />
        </button>
        <button
          type="button"
          aria-label={labels?.fit ?? 'Fit ' + kind + ' to width'}
          onClick={() => setZoom(1)}
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          aria-label={labels?.zoomIn ?? 'Zoom in'}
          disabled={zoom >= 4}
          onClick={() => setZoom(zoom + 0.25)}
        >
          <ZoomIn size={16} />
        </button>
      </div>
      {error && (
        <p role="alert" className="p-2 text-warning">
          {error === 'file'
            ? (labels?.fileError ??
              'This PDF could not be displayed. You can still open its original.')
            : (labels?.pageError ??
              'This page could not be displayed. You can open the original PDF.')}
        </p>
      )}
      <div
        className="drawing-sheet"
        ref={viewport}
        tabIndex={0}
        aria-label={labels?.sheet ?? (kind === 'drawing' ? 'Drawing sheet' : 'PDF sheet')}
      >
        <canvas
          ref={canvas}
          role="img"
          aria-label={`${filename}, ${labels?.page(page) ?? 'page ' + page}`}
          data-rendered-page={painted}
        />
      </div>
    </section>
  );
}
