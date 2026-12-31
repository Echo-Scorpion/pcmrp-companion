import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Download, Eye, Printer, ZoomIn, ZoomOut } from 'lucide-react';
import { openPrintSheet, useControlledTask } from './useControlledTask';
import { verifyOutput, type ControlledClient, type Original } from './controlledClient';
import { download } from './controlledDownload';
import {
  actorText,
  choices,
  limits,
  reference,
  responseStatus,
  scopeText,
  sourceText,
} from './controlledModel';
import { ScopeFacts } from './ControlledFacts';
import type { ControlledDetail, ServiceContext } from './generated/types.gen';
import { extended, fileTypes, printable, streamed } from './controlledMedia/formats';
import { wordMime } from './procedureManuals/manual';
import WordPreview from './procedureManuals/WordPreview';
import './drawingLibrary.css';

const FilePreview = lazy(() => import('./controlledMedia/FilePreview'));
const DrawingPreview = lazy(() => import('./DrawingPreview'));

type PageRendered = (page: number, pageCount: number) => void;

function ImagePreview({
  src,
  title,
  onPageRendered,
}: {
  src: string;
  title: string;
  onPageRendered?: PageRendered;
}) {
  const [scale, setScale] = useState(1);
  const [failed, setFailed] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const element = image.current;
    if (!element || !onPageRendered) return;
    const loaded = () => {
      if (element.isConnected && element.naturalWidth && element.getClientRects().length)
        onPageRendered(1, 1);
    };
    // The image may have loaded while this authorized workspace was hidden.
    if (element.complete) loaded();
    else element.addEventListener('load', loaded, { once: true });
    return () => element.removeEventListener('load', loaded);
  }, [src, onPageRendered]);
  function zoom(next: number) {
    const viewport = sheet.current;
    if (!viewport || next === scale || next < 1 || next > 4) return;
    const centerX = (viewport.scrollLeft + viewport.clientWidth / 2) / viewport.scrollWidth;
    const centerY = (viewport.scrollTop + viewport.clientHeight / 2) / viewport.scrollHeight;
    setScale(next);
    requestAnimationFrame(() => {
      viewport.scrollLeft = centerX * viewport.scrollWidth - viewport.clientWidth / 2;
      viewport.scrollTop = centerY * viewport.scrollHeight - viewport.clientHeight / 2;
    });
  }
  if (failed)
    return (
      <p role="alert">
        This image could not be displayed. Check the original before using this revision.
      </p>
    );
  return (
    <section aria-label={'Image preview · ' + title} className="drawing-preview">
      <div className="drawing-preview-tools">
        <button
          type="button"
          aria-label="Zoom image out"
          disabled={scale === 1}
          onClick={() => zoom(scale - 0.5)}
        >
          <ZoomOut size={16} />
        </button>
        <span role="status">{scale * 100}%</span>
        <button
          type="button"
          aria-label="Zoom image in"
          disabled={scale === 4}
          onClick={() => zoom(scale + 0.5)}
        >
          <ZoomIn size={16} />
        </button>
        <button type="button" disabled={scale === 1} onClick={() => zoom(1)}>
          Fit image
        </button>
      </div>
      <div
        className="drawing-sheet"
        ref={sheet}
        tabIndex={0}
        aria-label="Image sheet"
        aria-keyshortcuts="+ - 0"
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === '+' || event.key === '=') zoom(scale + 0.5);
          if (event.key === '-') zoom(scale - 0.5);
          if (event.key === '0') zoom(1);
        }}
      >
        <div style={{ width: scale * 100 + '%', height: scale * 100 + '%' }}>
          <img
            ref={image}
            src={src}
            alt={title}
            draggable={false}
            onError={() => setFailed(true)}
          />
        </div>
      </div>
    </section>
  );
}

export function OriginalPreview({
  encoded,
  blob,
  type,
  title,
  context,
  onPageRendered,
}: {
  encoded: string;
  blob?: Blob;
  type: string;
  title: string;
  context?: ServiceContext;
  onPageRendered?: PageRendered;
}) {
  if (type === wordMime)
    return context ? (
      <WordPreview
        context={context}
        encoded={encoded}
        title={title}
        onPageRendered={onPageRendered}
      />
    ) : (
      <p role="alert">Reopen Documents to verify this Word file.</p>
    );
  if (extended(type))
    return (
      <Suspense fallback={<p role="status">Opening preview…</p>}>
        <FilePreview
          type={type}
          encoded={encoded}
          blob={blob}
          title={title}
          onPageRendered={onPageRendered}
        />
      </Suspense>
    );
  return (
    <div className="cd-preview">
      {type === 'application/pdf' ? (
        <Suspense fallback={<p role="status">Opening PDF…</p>}>
          <DrawingPreview
            encoded={encoded}
            filename={title}
            capture={null}
            onPageRendered={onPageRendered}
          />
        </Suspense>
      ) : (
        <ImagePreview
          src={'data:' + type + ';base64,' + encoded}
          title={title}
          onPageRendered={onPageRendered}
        />
      )}
    </div>
  );
}

function PaperHeader({ detail, compact = false }: { detail: ControlledDetail; compact?: boolean }) {
  const p = detail.publication;
  const form = p.kind === 'form';
  const scope = detail.link?.scope ?? p.scope;
  const work =
    !form &&
    scopeText(
      compact && scopeText(scope).length > 480
        ? { job: scope.job, serial: scope.serial, part: scope.part, operation: scope.operation }
        : scope,
    );
  return (
    <header>
      <strong>
        {reference(p)} · {p.title}
      </strong>
      <p>
        {form ? 'Template approved by ' : 'Approved by '}
        {actorText(p.approved)}
        {p.status !== 'current'
          ? ' · ' + p.status.toUpperCase() + ' · Historical copy'
          : !form && ' · Approved copy'}
      </p>
      {p.withdrawn && (
        <p>
          Withdrawn by {actorText(p.withdrawn)}
          {!compact && ' · ' + p.withdrawal_reason}
        </p>
      )}
      {!form && <p>{sourceText(detail.definition)}</p>}
      {!form && !compact && detail.definition.instructions && (
        <p>
          <strong>Instructions</strong> · {detail.definition.instructions}
        </p>
      )}
      {work && (
        <p>
          <strong>{detail.link ? 'Pinned work' : 'Applies to'}</strong> · {work}
        </p>
      )}
      {!form && !compact && detail.link?.note && (
        <p>
          <strong>Pin instructions</strong> · {detail.link.note}
        </p>
      )}
      {compact && (
        <p>
          <strong>
            Keep with the instructions for {reference(p)} printed before these sheets.
          </strong>
        </p>
      )}
    </header>
  );
}

function PrintForm({ detail, blank }: { detail: ControlledDetail; blank: boolean }) {
  const entry = blank ? null : detail.entry;
  const status = entry && detail.link && responseStatus(entry, detail.link);
  const fields = detail.definition.fields;
  return (
    <>
      <PaperHeader detail={detail} />
      <h2>
        {status?.historical && 'Historical evidence · '}
        {status?.heading ?? 'Blank form'}
      </h2>
      <ScopeFacts scope={detail.link?.scope ?? detail.publication.scope} />
      {detail.link ? (
        <p>
          Issue {detail.link.link_id} · {actorText(detail.link.issued)}
        </p>
      ) : (
        <p>
          Job ____________________ &nbsp; Serial ____________________ &nbsp; Operation
          ____________________
        </p>
      )}
      {detail.definition.instructions && <p>{detail.definition.instructions}</p>}
      {detail.link?.note && (
        <p>
          <strong>Issue instructions</strong> · {detail.link.note}
        </p>
      )}
      <table>
        <thead>
          {detail.publication.status !== 'current' && (
            <tr>
              <th colSpan={3}>
                {reference(detail.publication)} · {detail.publication.status.toUpperCase()} ·
                Historical copy
              </th>
            </tr>
          )}
          {status?.historical && (
            <tr>
              <th colSpan={3}>
                {reference(detail.publication)} · Response {entry?.version} · {status.notice}
              </th>
            </tr>
          )}
          <tr>
            <th>Check</th>
            <th>Response</th>
            <th>Unit / limits</th>
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => {
            const value = entry?.answers.find((answer) => answer.key === field.key)?.value;
            return (
              <tr key={field.key}>
                <td>
                  <strong>
                    {field.label}
                    {field.required ? ' *' : ''}
                  </strong>
                  {field.hint && <div>{field.hint}</div>}
                </td>
                <td>
                  {entry
                    ? value === true
                      ? 'Signed'
                      : (value ?? '—')
                    : choices(field)
                        .map((option) => '□ ' + option)
                        .join('    ') || (field.kind === 'signoff' ? 'Initials ___________' : ' ')}
                  {entry?.exceptions.includes(field.key) && <strong> · Exception</strong>}
                </td>
                <td>{[field.unit, limits(field)].filter(Boolean).join(' · ')}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p>* Required</p>
      {entry ? (
        <>
          {entry.reason && (
            <p>
              <strong>Correction reason</strong> {entry.reason}
            </p>
          )}
          {entry.note && (
            <p>
              <strong>Notes</strong> {entry.note}
            </p>
          )}
          <p>
            {entry.stage === 'draft' ? 'Unsigned draft saved by' : 'Signed by'}{' '}
            {actorText(entry.recorded)} · {entry.recorded.sid}
          </p>
        </>
      ) : (
        <>
          <p>Notes ____________________________________________________________________</p>
          <p>
            Employee _______________________ Signature _______________________ Date ______________
          </p>
        </>
      )}
    </>
  );
}

type Copy = { detail: ControlledDetail; original?: Original; blank: boolean };
export function PrintedCopy({ detail, original, blank }: Copy) {
  if (!original) return <PrintForm detail={detail} blank={blank} />;
  if (!printable(original.file.media_type)) return null;
  // Long instructions must not repeat across 64 sheets or squeeze a drawing
  // off its page. Keep all text together and identify the set on each sheet.
  const notes = [
    detail.definition.instructions,
    detail.link?.note,
    detail.publication.withdrawal_reason,
  ].join(' ');
  const cover =
    notes.length > 480 ||
    notes.split(/\r?\n/).length > 5 ||
    scopeText(detail.link?.scope ?? detail.publication.scope).length > 480;
  return (
    <>
      {cover && (
        <div className="cd-print-instructions">
          <h2>Instructions for {reference(detail.publication)} · Keep with the drawing sheets</h2>
          {detail.link && <p>Pin {detail.link.link_id}</p>}
          <PaperHeader detail={detail} />
        </div>
      )}
      {Array.from({ length: detail.definition.pages ?? 1 }, (_, i) => (
        <section className="cd-printed-page" key={i}>
          <PaperHeader detail={detail} compact={cover} />
          {original.file.media_type === 'application/pdf' ? (
            <canvas />
          ) : (
            <img
              alt={detail.publication.title}
              src={'data:' + original.file.media_type + ';base64,' + original.encoded}
            />
          )}
          <footer>
            {reference(detail.publication)} · Page {i + 1} of {detail.definition.pages}
            {detail.link && ' · Pin ' + detail.link.link_id}
          </footer>
        </section>
      ))}
    </>
  );
}

export function ControlledOutput({
  detail,
  client,
  onChanged,
}: {
  detail: ControlledDetail;
  client: ControlledClient;
  onChanged: () => void;
}) {
  const { run, busy, error, cancel } = useControlledTask();
  const [percent, setPercent] = useState<number>();
  const [preview, setPreview] = useState<Original>();
  const previewButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (preview) previewButton.current?.scrollIntoView({ block: 'start' });
  }, [preview]);
  const [print, setPrint] = useState<{ sheet: HTMLElement; copy: Copy }>();
  const { file, pages } = detail.definition;
  const title = reference(detail.publication);
  async function originalForDisplay(signal: AbortSignal) {
    setPercent(undefined);
    const original = await client.original(detail, signal, setPercent);
    await verifyOutput(client, detail, signal, onChanged);
    return original;
  }

  function printCopy(blank: boolean) {
    if (file && !printable(file.media_type)) return;
    void run(async (signal) => {
      const fresh = await verifyOutput(client, detail, signal, onChanged);
      const original = file ? await client.original(fresh, signal) : undefined;
      const { sheet, close } = openPrintSheet(signal, () => setPrint(undefined));
      try {
        flushSync(() => setPrint({ sheet, copy: { detail: fresh, original, blank } }));
        signal.throwIfAborted();
        if (original?.file.media_type === 'application/pdf') {
          const { renderControlledPdf } = await import('./controlledPdf');
          signal.throwIfAborted();
          await renderControlledPdf(
            original.bytes,
            Array.from(sheet.querySelectorAll('canvas')),
            signal,
          );
        } else if (original) await sheet.querySelector('img')?.decode();
        await document.fonts.ready;
        // A supervisor can withdraw the file while a long PDF is rendering.
        await verifyOutput(client, fresh, signal, onChanged);
        signal.throwIfAborted();
        sheet.className = 'cd-paper';
        sheet.hidden = false;
        window.print();
      } finally {
        if (!signal.aborted) close();
      }
    });
  }
  return (
    <section className="cd-output" aria-label={file ? 'Managed original' : 'Print form'}>
      {file && (
        <div className="cd-subtle">
          {detail.publication.status !== 'current' && (
            <p className="cd-warning">
              {detail.publication.withdrawn ? 'Withdrawn' : 'Superseded'} original. Downloaded files
              keep their original contents. Check the revision before use.
            </p>
          )}
          <p>
            {sourceText(detail.definition)} ·{' '}
            {file.media_type === wordMime
              ? 'DOCX · Word manual'
              : extended(file.media_type)
                ? fileTypes[file.media_type][0].toUpperCase()
                : file.media_type.split('/')[1].toUpperCase() +
                  ' · ' +
                  pages +
                  (pages === 1 ? ' page' : ' pages')}
            {' · '}
            {file.byte_length.toLocaleString()} bytes
          </p>
          <details>
            <summary>SHA-256 fingerprint</summary>
            <code>{file.sha256}</code>
          </details>
        </div>
      )}
      <div className="cd-actions">
        {file ? (
          <>
            <button
              type="button"
              ref={previewButton}
              aria-expanded={!!preview}
              className="workspace-button"
              disabled={busy}
              onClick={() =>
                preview
                  ? setPreview(undefined)
                  : void run(async (signal) => setPreview(await originalForDisplay(signal)))
              }
            >
              <Eye size={15} />
              {preview ? 'Close preview' : 'Preview original'}
            </button>
            <button
              type="button"
              className="workspace-button"
              disabled={busy}
              onClick={() =>
                void run(async (signal) => download(await originalForDisplay(signal), detail))
              }
            >
              <Download size={15} />
              Download original
            </button>
            {file.media_type === wordMime ? (
              <small>
                Download opens the original. A supervisor can edit the current manual here and
                review a new revision.
              </small>
            ) : !printable(file.media_type) ? (
              <small>Download saves the complete approved original.</small>
            ) : (
              <button
                type="button"
                className="workspace-button"
                disabled={busy}
                onClick={() => printCopy(false)}
              >
                <Printer size={15} />
                Print all pages
              </button>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              className="workspace-button"
              disabled={busy}
              onClick={() => printCopy(true)}
            >
              <Printer size={15} />
              Print blank
            </button>
            {detail.entry && (
              <button
                type="button"
                className="workspace-button"
                disabled={busy}
                onClick={() => printCopy(false)}
              >
                <Printer size={15} />
                Print {detail.entry.stage === 'draft' ? 'saved draft' : 'filled form'}
              </button>
            )}
          </>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {busy && (
        <div className="cd-actions">
          <p role="status">
            {file && streamed(file) && percent !== undefined
              ? 'Reading original · ' + percent + '%'
              : 'Checking the retained revision…'}
          </p>
          {file && streamed(file) && (
            <button type="button" className="workspace-button" onClick={cancel}>
              Cancel transfer
            </button>
          )}
        </div>
      )}
      {preview && (
        <OriginalPreview
          context={client.context}
          encoded={preview.encoded}
          blob={preview.blob}
          type={preview.file.media_type}
          title={title}
        />
      )}
      {print && createPortal(<PrintedCopy {...print.copy} />, print.sheet)}
    </section>
  );
}
