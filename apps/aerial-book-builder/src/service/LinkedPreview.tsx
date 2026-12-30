import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { CloudDownload, ExternalLink, FileWarning, X } from 'lucide-react';
import { fileDate, fileInfo, fileSize } from './linkedLibraryFiles';
import { ControlledCopy, type CopyOffer } from './controlledIntake/ControlledCopy';
import {
  LibraryError,
  type LibraryItem,
  type LibraryPreview,
  type LibraryScope,
  type LibraryClient,
  type OfficeSection,
} from './linkedLibrary';

const DrawingPreview = lazy(() => import('./DrawingPreview'));

function Section({ name, section }: { name: string; section: OfficeSection }) {
  const excel = name.toLowerCase().endsWith('.xlsx');
  if (!section.rows.length) return <p>No visible text on this page.</p>;
  return excel ? (
    <div className="lk-sheet" tabIndex={0} role="region" aria-label={section.title}>
      <table aria-label={section.title}>
        <tbody>
          {section.rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, key) => (
                <td key={key}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <article className="lk-paper" aria-label={section.title} tabIndex={0}>
      {section.rows.map((row, index) =>
        row.length > 1 ? (
          <div key={index} className="lk-columns">
            {row.map((cell, key) => (
              <span key={key}>{cell}</span>
            ))}
          </div>
        ) : (
          <p key={index}>{row[0]}</p>
        ),
      )}
    </article>
  );
}

function Preview({
  data,
  name,
  rendered,
}: {
  data: LibraryPreview;
  name: string;
  rendered: (problem: string) => void;
}) {
  const [index, setIndex] = useState(0);
  const [unreadable, imageFailed] = useState(false);
  const renderedPage = useCallback(
    (_page: number, count: number) =>
      rendered(count > 64 ? 'Controlled documents accept PDFs up to 64 pages.' : ''),
    [rendered],
  );
  if (data.kind === 'text')
    return (
      <>
        {data.truncated && (
          <p role="status" className="lk-partial">
            Showing the start of this file. Open the original to read the rest.
          </p>
        )}
        <pre className="lk-plain" tabIndex={0}>
          {data.text || 'This text file is empty.'}
        </pre>
      </>
    );
  if (data.kind === 'pdf')
    return (
      <Suspense fallback={<p>Drawing page…</p>}>
        <DrawingPreview
          encoded={data.data}
          filename={name}
          capture={null}
          onPageRendered={renderedPage}
        />
      </Suspense>
    );
  if (data.kind !== 'office')
    return unreadable ? (
      <p role="alert" className="lk-inset">
        This image could not be displayed. Refresh the folder and choose it again.
      </p>
    ) : (
      <div className="lk-image">
        <img
          alt={name}
          src={'data:image/' + data.kind + ';base64,' + data.data}
          onError={() => imageFailed(true)}
          onLoad={({ currentTarget: image }) => {
            const { naturalWidth: width, naturalHeight: height } = image;
            if (width && height)
              rendered(
                width * height > 16_000_000 || Math.max(width, height) > 16384
                  ? 'Controlled documents accept images up to 16 megapixels and 16,384 pixels per side.'
                  : '',
              );
          }}
        />
      </div>
    );
  const choice = name.toLowerCase().endsWith('.pptx') ? 'Slide' : 'Worksheet';
  return (
    <>
      {data.truncated && (
        <p role="status" className="lk-partial">
          Partial preview. Some saved content is missing here. Open the original before relying on
          these values.
        </p>
      )}
      {data.sections.length > 1 && (
        <label className="lk-selection">
          {choice}
          <select
            aria-label={choice}
            value={index}
            onChange={(event) => setIndex(Number(event.target.value))}
          >
            {data.sections.map((section, i) => (
              <option value={i} key={i}>
                {section.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {data.sections.length === 1 && name.toLowerCase().endsWith('.xlsx') && (
        <strong className="lk-selection">{data.sections[0].title}</strong>
      )}
      {data.sections[index] ? (
        <Section key={index} name={name} section={data.sections[index]} />
      ) : (
        <p>There is no visible text to show.</p>
      )}
      <p className="lk-footnote">
        Text and saved values only. Open the original for pictures, charts and full formatting.
      </p>
    </>
  );
}

type PreviewProps = {
  client: LibraryClient;
  scope: LibraryScope;
  item: LibraryItem;
  practice: boolean;
  onDenied: () => void;
  onClose: () => void;
  onOpen: () => void;
  location?: string;
  folder: string;
  offer?: CopyOffer;
  showFolder: () => void;
  busy: boolean;
};

export function LinkedPreview({
  client,
  scope,
  item,
  practice,
  onDenied,
  onClose,
  onOpen,
  location,
  folder,
  offer,
  showFolder,
  busy,
}: PreviewProps) {
  const info = fileInfo(item);
  const [ready, setReady] = useState(!item.onlineOnly);
  const [data, setData] = useState<LibraryPreview>();
  const [rendered, setRendered] = useState<string>();
  const [error, setError] = useState<LibraryError>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!ready || !info.supported) return;
    let live = true;
    // Moving through adjacent rows should not download every original.
    const delay = setTimeout(() => {
      void client.preview(scope, item).then(
        (value) => {
          if (live) setData(value);
        },
        (e: LibraryError) => {
          if (!live) return;
          if (e.code === 'library-denied') {
            onDenied();
            return;
          }
          setError(e);
        },
      );
    }, 120);
    return () => {
      live = false;
      clearTimeout(delay);
    };
  }, [ready, client, item, scope, info.supported, refresh, onDenied]);
  return (
    <aside className="lk-preview" aria-label="File preview">
      <header>
        <div>
          <h3>{item.name}</h3>
          {location && <p className="lk-location">{location}</p>}
          <p>
            {fileSize(item.bytes)} · {fileDate(item.modified)}
          </p>
        </div>
        <button
          type="button"
          aria-label="Close preview"
          className="workspace-button lk-icon"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </header>
      {info.supported && (
        <div className="lk-open">
          <button
            type="button"
            className="workspace-button lk-primary"
            onClick={onOpen}
            disabled={busy || error?.code === 'library-changed'}
          >
            <ExternalLink size={16} />
            Open in {info.editor}
          </button>
          {location && (
            <button type="button" className="workspace-button" onClick={showFolder} disabled={busy}>
              Show folder
            </button>
          )}
          {offer && data && rendered !== undefined && (
            <ControlledCopy
              client={client}
              scope={scope}
              item={item}
              preview={data}
              offer={rendered || offer}
              folder={folder}
              practice={practice}
              onDenied={onDenied}
              disabled={busy}
            />
          )}
          {practice && <span>You're in practice. This file is real.</span>}
        </div>
      )}
      {!info.supported ? (
        <div className="lk-inset">
          <FileWarning size={22} />
          <p>
            Companion does not open macros, programs or shortcuts. Ask the owner for a PDF or a
            standard Word, Excel or PowerPoint file.
          </p>
        </div>
      ) : !ready ? (
        <div className="lk-inset">
          <CloudDownload size={32} />
          <h3>Online only</h3>
          <p>OneDrive can download the file to show a preview.</p>
          <button className="workspace-button" type="button" onClick={() => setReady(true)}>
            Load preview
          </button>
        </div>
      ) : error ? (
        <div className="lk-inset">
          <p role="alert">{error.message}</p>
          {!['library-large', 'library-changed'].includes(error.code) && (
            <button
              className="workspace-button"
              type="button"
              onClick={() => {
                setError(undefined);
                setRefresh((v) => v + 1);
              }}
            >
              Try preview again
            </button>
          )}
        </div>
      ) : data ? (
        <Preview name={item.name} data={data} rendered={setRendered} />
      ) : (
        <p className="lk-inset" role="status">
          Loading preview…
        </p>
      )}
    </aside>
  );
}

export function LinkDecision({
  file,
  link,
  cancel,
  proceed,
}: {
  file?: string;
  link: string;
  cancel: () => void;
  proceed: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="linked-decision-title"
      className="lk-decision"
      onCancel={cancel}
    >
      <h2 id="linked-decision-title">{file ? 'Open the original file?' : 'Remove this link?'}</h2>
      <strong>{file || link}</strong>
      <p>
        {file
          ? 'This file is outside UTEM-Practice. If you save changes in the desktop app, OneDrive may share them with your team. You can stay here to preview it.'
          : 'This removes the shortcut from your Companion account on this computer. The folder, its files and approved copies stay where they are.'}
      </p>
      <footer>
        <button type="button" className="workspace-button" onClick={cancel}>
          Cancel
        </button>
        <button type="button" className="workspace-button lk-primary" onClick={proceed}>
          {file ? 'Open original' : 'Remove link'}
        </button>
      </footer>
    </dialog>
  );
}
