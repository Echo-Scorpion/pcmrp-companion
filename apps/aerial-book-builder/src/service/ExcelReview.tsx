import { useUiText } from './interfaceLanguage';
import { UiFailure, formatUi, issueText } from './interfaceLanguage/issue';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, FileSpreadsheet, X } from 'lucide-react';
import {
  ExcelExportProblem,
  saveExcel,
  type ExcelScope,
  type ExcelWorkbook,
} from './excelWorkbook';
import {
  defaultStructure,
  structureProblem,
  structureWorkbook,
  type BomExcelSource,
  type StructureOptions,
} from './bomStructureExcel';
import { unchangedWorkbook } from './excelSummary';
import { selectWorkbook, type ExcelChoices } from './excelSelection';
import { ExcelSelectionPanel } from './ExcelSelectionPanel';

type Request = { scope: number; options?: StructureOptions };
type Preview = {
  request: Request;
  workbook?: ExcelWorkbook;
  error?: string | UiFailure;
  progress?: { done: string; total: string };
};
type Saving = 'checking' | 'saving' | 'expired' | null;
function message(error: unknown) {
  return error instanceof ExcelExportProblem
    ? (error.localized ?? error.message)
    : error instanceof UiFailure
      ? error
      : new UiFailure('Could not prepare the workbook. Check your connection and try again.');
}

function BomLevels({
  value,
  change,
}: {
  value: StructureOptions;
  change: (value: StructureOptions) => void;
}) {
  const t = useUiText();
  const dated = value.level !== 'first' || value.dated;
  return (
    <div className="excel-depth">
      <div className="excel-fields">
        <fieldset className="excel-levels">
          <legend>{t('Include levels')}</legend>
          <div>
            {(['first', 'through', 'all'] as const).map((level, i) => (
              <label key={level}>
                <input
                  type="radio"
                  name="excel-depth"
                  value={level}
                  checked={value.level === level}
                  onChange={() => change({ ...value, level })}
                />
                {[t('First level'), t('Through level'), t('All levels')][i]}
              </label>
            ))}
          </div>
        </fieldset>
        {value.level === 'through' && (
          <label>
            {t('Last level')}
            <input
              type="number"
              min="1"
              max="128"
              step="1"
              value={value.depth}
              onChange={(e) => change({ ...value, depth: e.target.value })}
            />
          </label>
        )}
        <label>
          {t('Build quantity')}
          <input
            type="number"
            max="1000000"
            step="any"
            value={value.quantity}
            onChange={(e) => change({ ...value, quantity: e.target.value })}
          />
        </label>
        {dated && (
          <label>
            {t('Active on')}
            <input
              type="date"
              value={value.asOf}
              onChange={(e) => change({ ...value, asOf: e.target.value })}
            />
          </label>
        )}
      </div>
      {value.level === 'first' ? (
        <label className="excel-check">
          <input
            type="checkbox"
            checked={value.dated}
            onChange={(e) => change({ ...value, dated: e.target.checked })}
          />
          {t('Only include lines active on a date')}
        </label>
      ) : (
        <label className="excel-check">
          <input
            type="checkbox"
            checked={value.drafts}
            onChange={(e) => change({ ...value, drafts: e.target.checked })}
          />
          {t('Use available Preliminary BOMs for unopened branches')}
        </label>
      )}
      <p>
        {value.level === 'first' && !dated
          ? t('Includes every direct line, even if it starts later or has expired.')
          : t(
              'Includes the open edits and the child versions you chose. Dates include the first and last day.',
            )}{' '}
        {t('For example, 2 frames with 3 pins each use 6 pins per build.')}
      </p>
    </div>
  );
}

export function ExcelReview({
  scopes,
  bom,
  onCancel,
  onSaved,
  expired,
}: {
  scopes: ExcelScope[];
  bom?: BomExcelSource;
  onCancel: () => void;
  onSaved: () => void;
  expired: boolean;
}) {
  const t = useUiText();
  const dialog = useRef<HTMLDialogElement>(null);
  // Retain the source we opened. On Save, read again with the latest props.
  const [opened] = useState(() => ({ scopes, bom }));
  const [request, setRequest] = useState<Request>(() => ({
    scope: 0,
    options: bom ? (bom.initial ?? defaultStructure()) : undefined,
  }));
  const [preview, setPreview] = useState<Preview>();
  const [choices, setChoices] = useState<ExcelChoices>({});
  const [addTotals, setAddTotals] = useState(false);
  const [saving, setSaving] = useState<Saving>(null);
  const [failure, setFailure] = useState<string | UiFailure>('');
  const confirm = useRef<AbortController | null>(null);
  const problem = request.options && structureProblem(request.options, t);
  const stale = expired || saving === 'expired';
  const busy = saving === 'checking' || saving === 'saving';
  const current = !stale && preview?.request === request ? preview : undefined;
  const book = current?.workbook;
  const selection = useMemo(
    () => book && selectWorkbook(book, choices, addTotals, t),
    [book, choices, addTotals, t],
  );

  useLayoutEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    return () => {
      confirm.current?.abort();
      panel.close();
    };
  }, []);

  // Do not let a temporary loss of access revive a previous preview.
  if (expired && saving !== 'expired') setSaving('expired');
  useLayoutEffect(() => {
    if (stale) confirm.current?.abort();
  }, [stale]);

  useEffect(() => {
    if (stale || problem) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(
      async () => {
        try {
          const workbook =
            opened.bom && request.options
              ? await structureWorkbook(opened.bom, request.options, signal)
              : await opened.scopes[request.scope].load(signal, (done, total) => {
                  if (!signal.aborted)
                    setPreview({
                      request,
                      progress: { done: done.toLocaleString(), total: total.toLocaleString() },
                    });
                });
          if (!signal.aborted) setPreview({ request, workbook });
        } catch (error) {
          if (!signal.aborted) setPreview({ request, error: message(error) });
        }
      },
      request.options ? 160 : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [request, opened, problem, stale]);

  function refresh(next: Request) {
    setFailure('');
    setRequest(next);
    // Selection indices have meaning only within their original source.
    setChoices((old) =>
      Object.fromEntries(
        Object.entries(old).map(([name, choice]) => [
          name,
          { ...choice, picked: choice.picked ? new Set<number>() : undefined },
        ]),
      ),
    );
  }

  async function save() {
    if (!book || !selection || stale || busy || confirm.current || selection.problem) return;
    const controller = new AbortController();
    confirm.current = controller;
    const { signal } = controller;
    setSaving('checking');
    setFailure('');
    try {
      const latest =
        bom && request.options
          ? await structureWorkbook(bom, request.options, signal)
          : await scopes[request.scope].load(signal, () => {});
      signal.throwIfAborted();
      if (!unchangedWorkbook(book, latest)) {
        setSaving('expired');
        return;
      }
      setSaving('saving');
      const saved = await saveExcel(selection.data);
      if (!signal.aborted) {
        if (saved) onSaved();
        else setSaving(null);
      }
    } catch (error) {
      if (!signal.aborted) {
        setFailure(
          error instanceof ExcelExportProblem
            ? (error.localized ?? error.message)
            : error instanceof UiFailure
              ? error
              : new UiFailure(
                  'Could not save the workbook. Close any open copy and choose a writable folder.',
                ),
        );
        setSaving(null);
      }
    } finally {
      confirm.current = null;
    }
  }

  const title = book?.name ?? (bom ? 'BOM ' + bom.doc.bom.parent_part_number : t('Excel workbook'));
  const rowCount = selection?.sheets.reduce((total, sheet) => total + sheet.rows.length, 0);
  return createPortal(
    <dialog
      ref={dialog}
      className="excel-review"
      aria-label={t('Preview') + ' ' + title}
      onKeyDown={(event) => {
        if (
          event.key.toLowerCase() !== 'f' ||
          !(event.ctrlKey || event.metaKey) ||
          event.altKey ||
          event.shiftKey ||
          busy ||
          stale
        )
          return;
        const field = event.currentTarget.querySelector<HTMLInputElement>('input[data-excel-find]');
        if (!field) return;
        event.preventDefault();
        event.stopPropagation();
        field.focus();
        field.select();
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (saving !== 'saving') onCancel();
      }}
    >
      <header>
        <FileSpreadsheet size={23} aria-hidden />
        <div>
          <small>{t('Excel preview')}</small>
          <h2>{title}</h2>
        </div>
        <button
          type="button"
          className="settings-button"
          aria-label={t('Close Excel preview')}
          disabled={saving === 'saving'}
          onClick={onCancel}
        >
          <X size={16} aria-hidden />
        </button>
      </header>
      {stale ? (
        <p role="alert">
          {t('The results or your access changed. Close this preview and check the latest rows.')}
        </p>
      ) : (
        <div className="excel-review-body">
          <fieldset disabled={busy} className="excel-controls">
            {bom && request.options && (
              <>
                {bom.doc.dirty && (
                  <p className="excel-edit-note">
                    {t('Includes your unsaved edits. Exporting leaves the BOM open and unchanged.')}
                  </p>
                )}
                <BomLevels
                  value={request.options}
                  change={(options) => refresh({ ...request, options })}
                />
              </>
            )}
            {!bom && (scopes.length > 1 || scopes[0]?.hint) && (
              <div className="excel-scope">
                <label>
                  {t('Start with')}
                  <select
                    value={request.scope}
                    onChange={(e) => refresh({ scope: Number(e.target.value) })}
                  >
                    {scopes.map(({ label }, i) => (
                      <option value={i} key={i}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <p>
                  {scopes[request.scope]?.hint ??
                    t('Includes all matches, even rows beyond the screen.')}
                </p>
              </div>
            )}
            {problem ? (
              <p role="alert">{problem}</p>
            ) : current?.error ? (
              <p role="alert">
                {issueText(current.error, t)}{' '}
                <button
                  type="button"
                  className="settings-button"
                  onClick={() => refresh({ ...request })}
                >
                  {t('Retry')}
                </button>
              </p>
            ) : selection ? (
              <ExcelSelectionPanel
                selection={selection}
                choices={choices}
                change={setChoices}
                addTotals={addTotals}
                onTotals={setAddTotals}
              />
            ) : (
              <p role="status">
                {current?.progress
                  ? formatUi(t('Reading {done} of {total} rows…'), current.progress)
                  : t('Reading the selected rows…')}
              </p>
            )}
          </fieldset>
        </div>
      )}
      <footer>
        <div>
          {failure || selection?.problem ? (
            <p role="alert">{failure ? issueText(failure, t) : selection?.problem}</p>
          ) : busy ? (
            <span role="status">
              {saving === 'checking' ? t('Checking the latest rows…') : t('Saving workbook…')}
            </span>
          ) : selection && rowCount !== undefined ? (
            <span role="status">
              {rowCount.toLocaleString()} {rowCount === 1 ? t('row') : t('rows')}
              {' · '}
              {selection.data.sheets.length}{' '}
              {selection.data.sheets.length === 1 ? t('sheet') : t('sheets')}
            </span>
          ) : null}
        </div>
        <button
          className="settings-button"
          type="button"
          disabled={saving === 'saving'}
          onClick={onCancel}
        >
          {t('Cancel')}
        </button>
        <button
          className="settings-button"
          type="button"
          disabled={busy || stale || !selection || !!selection.problem}
          onClick={() => void save()}
        >
          <Download size={16} aria-hidden />
          {t('Save workbook')}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
