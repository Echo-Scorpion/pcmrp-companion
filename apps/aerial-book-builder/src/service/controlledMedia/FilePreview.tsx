import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FileSpreadsheet, FileText } from 'lucide-react';
import { isVideo, sheetMime } from './formats';
import { columnName, sample } from './previewData';
import './media.css';

type Props = {
  title: string;
  type: string;
  blob?: Blob;
  encoded: string;
  onPageRendered?: (page: number, total: number) => void;
};

function Video({ blob, title, onPageRendered }: Props) {
  const player = useRef<HTMLVideoElement>(null);
  const [failed, fail] = useState(false);
  useEffect(() => {
    const element = player.current;
    if (!element || !blob) return;
    const url = URL.createObjectURL(blob);
    element.src = url;
    return () => {
      element.pause();
      element.removeAttribute('src');
      element.load();
      URL.revokeObjectURL(url);
    };
  }, [blob]);
  return (
    <section className="cd-video" aria-label={'Video preview · ' + title}>
      <video
        ref={player}
        aria-label={title}
        controls
        preload="auto"
        playsInline
        disableRemotePlayback
        onError={() => fail(true)}
        onLoadedData={(event) => {
          const v = event.currentTarget;
          if (v.videoWidth > 0 && v.videoHeight > 0) onPageRendered?.(1, 1);
          else fail(true);
        }}
      />
      {(!blob || failed) && (
        <p role="alert">
          This device cannot play this video. Check the original or export a compatible MP4 or WebM
          copy.
        </p>
      )}
    </section>
  );
}

function Reading({ encoded, type, title, onPageRendered }: Props) {
  const [page, setPage] = useState(0);
  const view = useMemo(() => {
    try {
      return sample(encoded, type);
    } catch {
      return undefined;
    }
  }, [encoded, type]);
  const table = useMemo(() => {
    if (view && 'read' in view) {
      try {
        return view.read(page);
      } catch {
        return undefined;
      }
    }
  }, [view, page]);
  const panel = useRef<HTMLElement>(null);
  const readable = !!view && ('text' in view || !!table);
  useLayoutEffect(() => {
    if (readable && panel.current?.getClientRects().length) onPageRendered?.(1, 1);
  }, [readable, onPageRendered]);
  if (!view || !readable)
    return (
      <p role="alert">
        This preview could not be opened. Check the original before using this file.
      </p>
    );
  const columns = table ? Math.max(0, ...table.rows.map((row) => row.length)) : 0;
  const limited = 'text' in view ? view.limited : table?.limited;
  return (
    <section ref={panel} aria-label={'File preview · ' + title} className="cd-media-page">
      <header>
        {'text' in view ? <FileText size={18} /> : <FileSpreadsheet size={18} />}
        <strong>{title}</strong>
        {'sheets' in view && view.sheets.length > 1 && (
          <label>
            Worksheet
            <select value={page} onChange={(e) => setPage(Number(e.target.value))}>
              {view.sheets.map((sheet, i) => (
                <option key={i} value={i}>
                  {sheet}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>
      {type === sheetMime && (
        <p>
          Saved values only. Dates may appear as numbers. Check the original for formulas, charts
          and formatting.
        </p>
      )}
      {'text' in view ? (
        <pre tabIndex={0}>{view.text}</pre>
      ) : (
        table &&
        (columns ? (
          <div
            className="cd-sheet-scroll"
            key={page}
            tabIndex={0}
            aria-label="Worksheet cells"
            role="region"
          >
            <table aria-label={view.sheets[page]}>
              <thead>
                <tr>
                  <th scope="col">Row</th>
                  {Array.from({ length: columns }, (_, i) => (
                    <th key={i} scope="col">
                      {columnName(i)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, i) => (
                  <tr key={i}>
                    <th scope="row">{i + 1}</th>
                    {Array.from({ length: columns }, (_, j) => (
                      <td key={j}>{row[j] ?? ''}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>No cells in this preview.</p>
        ))
      )}
      {limited && (
        <p className="cd-warning">
          {'text' in view
            ? 'Preview limited to the first 200,000 characters.'
            : 'Partial preview. Up to 200 rows and 40 columns are shown. Long values may be shortened.'}
        </p>
      )}
    </section>
  );
}

export default function FilePreview(props: Props) {
  return isVideo(props.type) ? <Video {...props} /> : <Reading {...props} />;
}
