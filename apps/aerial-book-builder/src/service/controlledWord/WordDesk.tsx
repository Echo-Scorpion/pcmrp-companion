import { useEffect, useState, useRef, type KeyboardEvent } from 'react';
import {
  ChevronUp,
  ChevronDown,
  FileText,
  Search,
  RotateCcw,
  Check,
  PencilLine,
  ListFilter,
} from 'lucide-react';
import { ControlledDialog } from '../ControlledDialog';
import {
  type ControlledClient,
  ControlledProblem,
  type Intake,
  prepareIntake,
  verifyOutput,
} from '../controlledClient';
import { type LibraryDetail } from '../controlledLibrary';
import { useControlledLoad, useControlledTask } from '../useControlledTask';
import { wordMime } from '../procedureManuals/manual';
import { openWord, WordIssue, type WordSheet, type WordLine } from './wordPackage';
import { legalLine } from './wordRuns';
import './word.css';

function Photo({ picture, index }: { picture: Blob; index: number }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(picture);
    const photo = ref.current;
    if (photo) photo.src = url;
    return () => URL.revokeObjectURL(url);
  }, [picture]);
  return (
    <img
      ref={ref}
      className="docx-figure"
      alt={'Manual illustration ' + (index + 1)}
      loading="lazy"
    />
  );
}
function Line({
  row,
  sheet,
  value,
  change,
  focused,
}: {
  row: WordLine;
  sheet: WordSheet;
  value?: string;
  change?: (value: string) => void;
  focused?: boolean;
}) {
  const current = value ?? row.text;
  const style = row.pieces.filter((run) => run.value);
  const [editing, set] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const modified = value !== undefined;
  return (
    <div
      className="docx-line"
      data-line={row.id}
      data-changed={modified || undefined}
      data-focus={focused || undefined}
      data-title={row.title || undefined}
    >
      {change && !row.protected ? (
        <div className="docx-line-edit">
          <textarea
            aria-label={row.label}
            spellCheck={false}
            ref={field}
            value={current}
            dir="auto"
            rows={1}
            placeholder="Add text here"
            onChange={(e) => change(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault();
            }}
            onPaste={(event) => {
              const input = event.clipboardData.getData('text/plain');
              if (/[\r\n\t]/.test(input)) {
                event.preventDefault();
                const element = event.currentTarget;
                const plain = input.replace(/[\r\n\t]+/g, ' ');
                const next =
                  current.slice(0, element.selectionStart) +
                  plain +
                  current.slice(element.selectionEnd);
                const cursor = element.selectionStart + plain.length;
                change(next);
                requestAnimationFrame(() => element.setSelectionRange(cursor, cursor));
              }
            }}
            aria-invalid={!legalLine(current)}
            style={{
              fontWeight: style.length && style.every((r) => r.bold) ? 700 : undefined,
              fontStyle: style.length && style.every((r) => r.italic) ? 'italic' : undefined,
              textDecoration:
                style.length && style.every((r) => r.underline) ? 'underline' : undefined,
            }}
          />
          {modified && (
            <button
              className="docx-revert"
              type="button"
              title="Restore this line"
              aria-label={'Restore ' + row.label}
              onClick={() => {
                change(row.text);
                field.current?.focus();
              }}
            >
              <RotateCcw size={15} />
            </button>
          )}
          {!legalLine(current) && (
            <small role="alert">Use a single line up to 4,096 characters.</small>
          )}
        </div>
      ) : row.text ? (
        <div dir="auto" className="docx-text">
          {row.pieces.map((span, i) => (
            <span
              key={i}
              style={{
                fontWeight: span.bold ? 700 : undefined,
                fontStyle: span.italic ? 'italic' : undefined,
                textDecoration: span.underline ? 'underline' : undefined,
              }}
            >
              {span.value}
            </span>
          ))}
        </div>
      ) : null}
      {row.photos.map((photo, i) => (
        <Photo picture={sheet.pictures.get(photo)!} index={i} key={i} />
      ))}
      {change && modified && (
        <div className="docx-before">
          <button type="button" aria-expanded={editing} onClick={() => set((old) => !old)}>
            {editing ? 'Hide original' : 'Show original'}
          </button>
          {editing && <div dir="auto">{row.text || 'Blank'}</div>}
        </div>
      )}
    </div>
  );
}

function Paper({
  sheet,
  changes,
  onChange,
  active,
}: {
  sheet: WordSheet;
  changes?: Map<number, string>;
  onChange?: (row: WordLine, value: string) => void;
  active?: number;
}) {
  function render(row: WordLine) {
    return (
      <Line
        key={row.id}
        row={row}
        sheet={sheet}
        value={changes?.get(row.id)}
        change={onChange ? (value) => onChange(row, value) : undefined}
        focused={active === row.id}
      />
    );
  }
  return (
    <article className="docx-paper" aria-label="Manual contents">
      {sheet.blocks.map((block) =>
        'rows' in block ? (
          <div className="docx-table" key={'t' + block.id}>
            <table aria-label={'Table ' + block.id}>
              <tbody>
                {block.rows.map((row, i) => (
                  <tr key={i}>
                    {row.columns.map((col, j) => (
                      <td key={j} colSpan={col.span}>
                        {col.lines.map(render)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          render(block)
        ),
      )}
    </article>
  );
}

type Props = {
  client: ControlledClient;
  basis?: LibraryDetail;
  intake?: Intake;
  validated: boolean;
  done: (value: Intake, total: number) => void;
  cancel: () => void;
  markDirty?: () => void;
};
export default function WordDesk({
  client,
  basis,
  intake,
  validated,
  cancel,
  markDirty,
  done,
}: Props) {
  const { data: sheet, error: loadingError } = useControlledLoad(async (signal) => {
    const source = intake ?? (basis ? await client.original(basis, signal) : undefined);
    if (!source || source.file.media_type !== wordMime)
      throw new ControlledProblem('Choose a Word file.');
    if (intake && !validated) await client.stageFile(intake, signal, () => {});
    if (basis) await verifyOutput(client, basis, signal, () => {});
    signal.throwIfAborted();
    try {
      return openWord(source.bytes);
    } catch (problem) {
      throw new ControlledProblem(
        problem instanceof WordIssue ? problem.message : 'This Word file cannot be edited here.',
      );
    }
  });
  const task = useControlledTask();
  const [changes, set] = useState(new Map<number, string>());
  const [query, search] = useState('');
  const [active, activate] = useState<number>();
  const [filter, onlyEdits] = useState(false);
  const filterRef = useRef<HTMLInputElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const matches = (sheet?.lines ?? []).filter(
    (row) =>
      (!filter || changes.has(row.id)) &&
      (changes.get(row.id) ?? row.text).toLowerCase().includes(query.toLowerCase().trim()),
  );
  const location = matches.findIndex((row) => row.id === active);
  const count = changes.size;
  const problem = task.error || loadingError;
  function visit(direction: number) {
    if (!matches.length) return;
    const row =
      matches[
        location === -1
          ? direction === 1
            ? 0
            : matches.length - 1
          : (location + direction + matches.length) % matches.length
      ];
    activate(row.id);
    const selected = host.current?.querySelector<HTMLElement>('[data-line="' + row.id + '"]');
    selected?.scrollIntoView({ block: 'center', inline: 'center' });
    selected?.querySelector('textarea')?.focus({ preventScroll: true });
  }
  function navigate(event: KeyboardEvent) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      event.stopPropagation();
      filterRef.current?.select();
    }
  }
  function change(row: WordLine, text: string) {
    set((old) => {
      const next = new Map(old);
      if (row.text === text) next.delete(row.id);
      else next.set(row.id, text);
      return next;
    });
    task.setError('');
    markDirty?.();
  }
  function close() {
    if (!task.busy && (!count || window.confirm('Discard the edits made in this window?')))
      cancel();
  }
  const valid = sheet && count > 0 && Array.from(changes.values()).every(legalLine);
  function useEdits() {
    if (!sheet || !valid || task.busy) return;
    void task.run(async (signal) => {
      if (basis) await verifyOutput(client, basis, signal, () => {});
      signal.throwIfAborted();
      let result;
      try {
        result = sheet.bytes(changes);
      } catch (error) {
        throw new ControlledProblem(
          error instanceof WordIssue ? error.message : 'Check the highlighted lines and try again.',
        );
      }
      const candidate = await prepareIntake(new File([result], 'Manual.docx', { type: wordMime }));
      signal.throwIfAborted();
      done(candidate, count);
    });
  }
  return (
    <ControlledDialog title="Edit Word manual" wide close={close}>
      <div className="docx-editor" onKeyDown={navigate}>
        <div className="docx-toolbar">
          <div className="docx-id">
            <FileText size={19} />
            <strong>
              {basis ? basis.publication.code + ' · Rev ' + basis.publication.label : 'New manual'}
            </strong>
          </div>
          <div className="docx-find">
            <Search size={15} />
            <input
              type="search"
              aria-label="Find in manual"
              placeholder="Find in manual"
              ref={filterRef}
              value={query}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  visit(e.shiftKey ? -1 : 1);
                }
              }}
              onChange={(e) => {
                search(e.currentTarget.value);
                activate(undefined);
              }}
            />
            <span aria-live="polite">
              {query || filter ? (location >= 0 ? location + 1 + ' / ' : '') + matches.length : ''}
            </span>
            <button
              type="button"
              disabled={!matches.length}
              aria-label="Previous match"
              onClick={() => visit(-1)}
            >
              <ChevronUp size={17} />
            </button>
            <button
              type="button"
              disabled={!matches.length}
              aria-label="Next match"
              onClick={() => visit(1)}
            >
              <ChevronDown size={17} />
            </button>
          </div>
          <button
            className="workspace-button"
            type="button"
            onClick={() => {
              onlyEdits((f) => !f);
              activate(undefined);
            }}
            aria-pressed={filter}
          >
            <ListFilter size={16} />
            Search changes
          </button>
        </div>
        <div ref={host} className="docx-canvas" aria-busy={task.busy || (!sheet && !loadingError)}>
          {sheet ? (
            <fieldset disabled={task.busy}>
              <Paper sheet={sheet} changes={changes} onChange={change} active={active} />
            </fieldset>
          ) : !loadingError ? (
            <p role="status">Checking the Word document…</p>
          ) : null}
        </div>
        {problem && <p role="alert">{problem}</p>}
        <div className="docx-bottom">
          <div>
            <strong>
              <PencilLine size={15} /> {count === 1 ? '1 change' : count + ' changes'}
            </strong>
            <p>
              Edit the text in place. Pictures and styles stay in the file. Review before approval.{' '}
              {sheet?.notes.join(' ')}
            </p>
          </div>
          <button
            type="button"
            className="workspace-primary"
            disabled={!valid || task.busy}
            onClick={useEdits}
          >
            <Check size={17} />
            Use these edits
          </button>
        </div>
      </div>
    </ControlledDialog>
  );
}

export function ReviewedWord({ intake, seen }: { intake: Intake; seen: () => void }) {
  const [sheet] = useState(() => {
    try {
      return openWord(intake.bytes);
    } catch {
      return null;
    }
  });
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (sheet && root.current?.getClientRects().length) seen();
  }, [sheet, seen]);
  if (!sheet)
    return (
      <p role="alert">
        Unable to display this revision. Go back to editing and review the original.
      </p>
    );
  return (
    <div className="docx-canvas docx-review" ref={root}>
      <Paper sheet={sheet} />
    </div>
  );
}
