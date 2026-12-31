import { DocumentInput } from '../controlledMedia/DocumentInput';
import { formatUi, issueText } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { FileInput, Files, Plus, X } from 'lucide-react';
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { createPortal } from 'react-dom';
import type { ProcedureContent } from '../generated/types.gen';
import { useLeanDraft } from '../leanDrafts';
import '../lean.css';
import { readSource, type ReadWord, type Source } from './source';
import { FileEditor } from './FileEditor';
import { Review } from './Review';
import { type Placement } from './mapping';
import './import.css';

export type ProcedureImportProps = {
  draft: ProcedureContent;
  readWord: ReadWord;
  disabled?: boolean;
  apply: (next: ProcedureContent, at: number) => void;
};
type Entry = { source: Source; at: number };
type Queue = { entries: Entry[]; current: number };
type Stored = Queue | '';
type DialogProps = ProcedureImportProps & {
  queue: Queue;
  setQueue: Dispatch<SetStateAction<Stored>>;
  close: () => void;
};

export default function ProcedureImport(props: ProcedureImportProps) {
  return props.disabled ? <Launch disabled /> : <Available {...props} />;
}

function Launch({
  disabled,
  count = 0,
  open,
}: {
  disabled?: boolean;
  count?: number;
  open?: () => void;
}) {
  const t = useUiText();
  return (
    <button type="button" aria-haspopup="dialog" disabled={disabled} onClick={open}>
      <FileInput size={16} aria-hidden /> {t('Import files')}
      {count > 0 && ' · ' + formatUi(t('{count} queued'), { count })}
    </button>
  );
}

function Available(props: ProcedureImportProps) {
  const [open, setOpen] = useState(false);
  // The same authorized visit can supply several drafts. Never store originals,
  // file handles or document text in persistent browser storage.
  const [stored, setQueue] = useLeanDraft<Stored>(['import', 'procedure-files'], '');
  const queue = stored || { entries: [], current: 0 };
  return (
    <>
      <Launch open={() => setOpen(true)} count={queue.entries.length} />
      {open &&
        createPortal(
          <ImportDialog
            {...props}
            queue={queue}
            setQueue={setQueue}
            close={() => setOpen(false)}
          />,
          document.body,
        )}
    </>
  );
}

function countPages(source: Source) {
  return source.kind === 'pdf' ? new Set(source.rows.map((r) => r.parts[0])).size : 0;
}

function ImportDialog({ draft, readWord, apply, queue, setQueue, close }: DialogProps) {
  const t = useUiText();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<{
    file: string;
    current: number;
    total: number;
    page?: { current: number; total: number };
  }>();
  const [errors, setErrors] = useState<string[]>([]);
  const [review, setReview] = useState<{
    source: Source;
    draft: ProcedureContent;
    placement: Placement;
  }>();
  const [removal, setRemoval] = useState<'one' | 'all'>();
  const { entries, current } = queue;
  const entry = entries[current];
  const reviewing = review && entry?.source === review.source && draft === review.draft;

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => {
      pending.current?.abort();
      modal.close();
    };
  }, []);

  async function load(files: File[]) {
    if (pending.current || !files.length) return;
    if (entries.length + files.length > 20) {
      setErrors([
        t('Queue up to 20 files at once. Choose fewer files or finish some from the queue.'),
      ]);
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setErrors([]);
    setRemoval(undefined);
    let pages = entries.reduce((n, item) => n + countPages(item.source), 0);
    for (const [i, file] of files.entries()) {
      const position = { file: file.name, current: i + 1, total: files.length };
      setProgress(position);
      try {
        const source = await readSource(file, readWord, signal, (current, total) => {
          if (!signal.aborted) setProgress({ ...position, page: { current, total } });
        });
        signal.throwIfAborted();
        const added = countPages(source);
        if (pages + added > 128)
          throw Error(
            t('The queue holds 128 PDF pages. Finish some files and choose this one again.'),
          );
        pages += added;
        setQueue((previous) => ({
          entries: [...(previous ? previous.entries : []), { source, at: 0 }],
          current: previous ? previous.current : 0,
        }));
      } catch (error) {
        if (signal.aborted) return;
        const reason =
          error instanceof Error && !(error instanceof DOMException)
            ? issueText(error, t)
            : t('Could not read this file. Choose another copy.');
        setErrors((previous) => [...previous, file.name + ' · ' + reason]);
      }
      if (signal.aborted) return;
    }
    pending.current = null;
    setProgress(undefined);
  }

  function stop() {
    pending.current?.abort();
    pending.current = null;
    setProgress(undefined);
    setErrors((previous) => [
      ...previous,
      t(
        'Reading stopped. Completed files stay in the queue. Choose the unfinished files again to resume.',
      ),
    ]);
  }

  function change(source: Source, at: number) {
    setQueue({
      entries: entries.map((item, i) => (i === current ? { source, at } : item)),
      current,
    });
  }
  function remove(all: boolean) {
    const kept = all ? [] : entries.filter((_, i) => i !== current);
    setQueue(kept.length ? { entries: kept, current: Math.min(current, kept.length - 1) } : '');
    setRemoval(undefined);
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={title}
      className="lean-area procedure-import"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="lean-heading">
        <h2 id={title}>{reviewing ? t('Review imported steps') : t('Import procedures')}</h2>
        {!reviewing && entry && (
          <button type="button" disabled={!!progress} onClick={() => picker.current?.click()}>
            <Plus size={16} aria-hidden /> {t('Add files')}
          </button>
        )}
        <button type="button" onClick={close}>
          <X size={16} aria-hidden /> {t('Close')}
        </button>
      </header>

      <DocumentInput
        ref={picker}
        multiple
        hidden
        accept=".pdf,.docx,.txt"
        aria-label={t('Choose procedure files')}
        disabled={!!progress || reviewing}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          void load(files);
        }}
      />
      {reviewing ? (
        <Review
          source={review.source}
          draft={draft}
          placement={review.placement}
          back={(at) => {
            setReview(undefined);
            if (at != null) change(entry.source, at);
            requestAnimationFrame(() => titleInput.current?.focus());
          }}
          apply={({ content, at, remaining }) => {
            apply(content, at);
            if (remaining.length) change({ ...entry.source, rows: remaining }, 0);
            else remove(false);
            close();
          }}
        />
      ) : (
        <div className="pi-body lean-stack">
          {progress && (
            <div className="lean-note lean-line">
              <span role="status">
                {formatUi(t('File {current} of {total}'), {
                  current: progress.current,
                  total: progress.total,
                })}{' '}
                · {progress.file}
                {progress.page && ' · ' + formatUi(t('Page {current} of {total}'), progress.page)}
              </span>
              <button type="button" onClick={stop}>
                {t('Stop reading')}
              </button>
            </div>
          )}
          {errors.length > 0 && (
            <div className="lean-problem pi-errors">
              <div role="alert">
                {errors.map((text, i) => (
                  <p key={i}>{text}</p>
                ))}
              </div>
              <button type="button" onClick={() => setErrors([])}>
                {t('Dismiss')}
              </button>
            </div>
          )}
          <fieldset className="pi-fields lean-stack" disabled={!!progress} inert={!!progress}>
            {!entry ? (
              <div className="pi-empty">
                <Files size={38} aria-hidden />
                <h3>{t('Turn existing instructions into draft steps')}</h3>
                <p>
                  {t(
                    'Choose one or more local files. Review one file at a time to keep procedures separate.',
                  )}
                </p>
                <button
                  type="button"
                  className="lean-primary"
                  onClick={() => picker.current?.click()}
                >
                  <FileInput size={17} aria-hidden /> {t('Choose files')}
                </button>
                <div className="pi-formats">
                  <p>
                    <b>{t('PDF · 32 MB')}</b>
                    {t(
                      'Review up to 64 pages with text and optional page photos. Type the instructions for scanned pages.',
                    )}
                  </p>
                  <p>
                    <b>{t('Word · 16 MB')}</b>
                    {t(
                      'Import paragraphs and table rows from DOCX files. Export as PDF to include illustrations.',
                    )}
                  </p>
                  <p>
                    <b>{t('Text · 1 MB')}</b>
                    {t(
                      'Start with one step per nonempty line in a UTF-8 TXT file. Join lines or split instructions as needed.',
                    )}
                  </p>
                </div>
                <small>
                  {t(
                    'Queue up to 20 files and 128 PDF pages in this session. Originals stay on your device.',
                  )}
                </small>
                <small>
                  {t(
                    'To keep the whole PDF or DOCX with an instruction, a supervisor for both Documents and Procedures can use Import manuals in the approved library.',
                  )}
                </small>
              </div>
            ) : (
              <>
                <div className="lean-toolbar pi-source">
                  <label className="lean-grow">
                    {t('Source file ·')} {current + 1} {t('of')} {entries.length}
                    <select
                      aria-label={t('Source file')}
                      value={current}
                      onChange={(e) => {
                        setQueue({ ...queue, current: Number(e.target.value) });
                        setRemoval(undefined);
                      }}
                    >
                      {entries.map(({ source }, i) => (
                        <option key={i} value={i}>
                          {i + 1} · {source.name} · {source.rows.filter((r) => r.selected).length}{' '}
                          {t('of')} {source.rows.length} {t('selected')}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="button" onClick={() => setRemoval('one')}>
                    {t('Remove file')}
                  </button>
                  {entries.length > 1 && (
                    <button type="button" onClick={() => setRemoval('all')}>
                      {t('Clear queue')}
                    </button>
                  )}
                </div>
                {removal && (
                  <div className="lean-caution lean-line">
                    <p role="alert">
                      {t('Discard')}{' '}
                      {removal === 'all'
                        ? t('all queued files and edits')
                        : formatUi(t('the queued edits for {file}'), { file: entry.source.name })}
                      {t('? Your draft and originals stay unchanged.')}
                    </p>
                    <div className="lean-actions">
                      <button type="button" onClick={() => setRemoval(undefined)}>
                        {t('Keep')}
                      </button>
                      <button type="button" onClick={() => remove(removal === 'all')}>
                        {t('Discard')} {removal === 'all' ? t('queue') : t('file')}
                      </button>
                    </div>
                  </div>
                )}
                <FileEditor
                  key={current + entry.source.name}
                  titleInput={titleInput}
                  draft={draft}
                  {...entry}
                  change={change}
                  review={(placement) => setReview({ source: entry.source, draft, placement })}
                />
                <small>
                  {t(
                    'The queue stays here while you work. You can close this window and return from another draft. Only the steps you add will go to the service when you save.',
                  )}
                </small>
              </>
            )}
          </fieldset>
        </div>
      )}
    </dialog>
  );
}
