import { useMemo, useRef, useState } from 'react';
import { checklistForSample, checklistRows, type OpenChecklist } from './bookChecklistSections';
import {
  addDraft,
  assigned,
  checksPerPage,
  draftIssue,
  readDrafts,
  targetFor,
} from './bookDraftRevision';
import { notesKey } from './bookPreferences';
import type { BookUnit, BookUnits, BookWorkResponse } from './generated/types.gen';
import './bookChecklistDraft.css';

function serial(unit: BookUnit) {
  return JSON.stringify([unit.packet, unit.sales_order, unit.part_number]);
}

function families(units: BookUnit[]) {
  const groups = new Map<string, BookUnit[]>();
  for (const unit of units) {
    if (unit.unit_type !== 'aerial' || !unit.family) continue;
    const id = JSON.stringify(targetFor(unit));
    const group = groups.get(id);
    if (group) group.push(unit);
    else groups.set(id, [unit]);
  }
  return [...groups.values()];
}

function Sample({
  unit,
  revision,
  checks,
  page,
  pages,
}: {
  unit: BookUnit;
  revision: string;
  checks: string[];
  page: number;
  pages: number;
}) {
  return (
    <article className="book-sample" aria-label="Draft checklist sample">
      <header>
        <div>Draft · Preview only</div>
        <strong>Rev {revision || '—'}</strong>
      </header>
      <h3>Proposed checklist</h3>
      <dl>
        <div>
          <dt>Model family</dt>
          <dd>{unit.family}</dd>
        </div>
        <div>
          <dt>Serial</dt>
          <dd>{unit.part_number}</dd>
        </div>
        <div>
          <dt>Sales Order</dt>
          <dd>{unit.sales_order || '—'}</dd>
        </div>
      </dl>
      <table>
        <thead>
          <tr>
            <th scope="col">No.</th>
            <th scope="col">Check and notes</th>
            <th scope="col">Initials</th>
          </tr>
        </thead>
        <tbody>
          {checks.slice(page * checksPerPage, (page + 1) * checksPerPage).map((check, index) => (
            <tr key={index}>
              <td>{page * checksPerPage + index + 1}</td>
              <td>
                {check}
                <div className="book-sample-rule" />
              </td>
              <td />
            </tr>
          ))}
        </tbody>
      </table>
      {!checks.length && <p>Enter proposed checks to fill this page.</p>}
      <footer>
        <span>Draft · No production use</span>
        <span>
          Page {page + 1} of {pages}
        </span>
      </footer>
    </article>
  );
}

type Props = {
  book: BookWorkResponse;
  details: BookUnits;
  openOriginal?: OpenChecklist;
};

export default function BookChecklistDraft({ book, details, openOriginal }: Props) {
  const key = notesKey(book.context, 'checklists');
  const [drafts, setDrafts] = useState(() => readDrafts(key));
  const [selected, setSelected] = useState('');
  const [revision, setRevision] = useState('');
  const [contents, setContents] = useState('');
  const groups = families(details.units);
  const [targets, setTargets] = useState(() => (groups.length ? [targetFor(groups[0][0])] : []));
  const [unitId, setUnitId] = useState('');
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const full = useRef<HTMLDialogElement>(null);
  const saved = drafts?.find((draft) => draft.revision === selected);
  const proposed = saved?.targets ?? targets;
  const affected = details.units.filter((unit) => assigned(proposed, unit));
  const sample = affected.find((unit) => serial(unit) === unitId) ?? affected[0];
  const checks =
    saved?.checks ??
    contents
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  const pages = Math.max(1, Math.ceil(checks.length / checksPerPage));
  const problem = draftIssue(revision, checks, drafts ?? []);
  const missing = proposed.filter((target) => !affected.some((unit) => assigned([target], unit)));
  const skip = details.total - groups.reduce((n, group) => n + group.length, 0);
  const counts = useMemo(() => {
    const totals = new Map<string, number>();
    for (const { part_number } of details.units)
      totals.set(part_number, (totals.get(part_number) ?? 0) + 1);
    return totals;
  }, [details.units]);
  const retained = useMemo(
    () => (book.delivery ? checklistRows(book.delivery, book.section_page_counts) : []),
    [book.delivery, book.section_page_counts],
  );
  const original =
    sample && retained.length ? checklistForSample(details.units, sample, retained) : undefined;
  function orderLabel(unit: BookUnit) {
    if ((counts.get(unit.part_number) ?? 0) < 2) return '';
    return (unit.sales_order ? ' · Order ' + unit.sales_order : '') + ' · Packet ' + unit.packet;
  }
  const inputDisabled = !!saved || busy;
  const pageControls = pages > 1 && (
    <>
      <button className="book-btn" type="button" disabled={!page} onClick={() => setPage(page - 1)}>
        Previous sample page
      </button>
      <button
        className="book-btn"
        type="button"
        disabled={page + 1 >= pages}
        onClick={() => setPage(page + 1)}
      >
        Next sample page
      </button>
    </>
  );
  const sheet = sample && (
    <Sample
      unit={sample}
      checks={checks}
      revision={saved?.revision ?? revision}
      pages={pages}
      page={page}
    />
  );

  function save() {
    if (problem || !drafts || !targets.length || busy || saved) return;
    const draft = { revision: revision.trim(), targets, checks };
    setBusy(true);
    setError(false);
    void addDraft(key, draft)
      .then(
        (next) => {
          setDrafts(next);
          setSelected(draft.revision);
          setContents('');
          setRevision('');
        },
        () => {
          setError(true);
          setDrafts(readDrafts(key));
        },
      )
      .finally(() => setBusy(false));
  }

  return (
    <>
      <p className="book-inspect-summary">
        <strong>Checklist revisions</strong> · {affected.length} of {details.total} units in this
        draft
      </p>
      <p>
        Try proposed checks on a separate sample. Local revisions stay with your sign-in on this
        device. They cannot replace, approve or print a production checklist.
      </p>
      {!!skip && (
        <p>
          {skip} {skip === 1 ? 'unit has' : 'units have'} no identified aerial family.
        </p>
      )}
      {!!missing.length && (
        <p role="status">
          No matching retained source in this review for{' '}
          {missing.map((row) => row.family).join(', ')}. Those assignments are excluded.
        </p>
      )}
      <div className="book-draft-layout">
        <div>
          <label className="book-field">
            Local revisions
            <select
              className="book-input"
              value={selected}
              disabled={busy}
              onChange={(event) => {
                setSelected(event.target.value);
                setUnitId('');
                setPage(0);
                setError(false);
              }}
            >
              <option value="">Working draft</option>
              {drafts?.map((row) => (
                <option key={row.revision} value={row.revision}>
                  {row.revision}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="book-draft-sources">
            <legend>Model assignments in this review</legend>
            {groups.map((group) => {
              const unit = group[0];
              const identity = targetFor(unit);
              const included = assigned(proposed, unit);
              const source = unit.checklist;
              return (
                <div
                  key={JSON.stringify(identity)}
                  role="group"
                  aria-label={unit.family + ' source'}
                >
                  <label>
                    <input
                      type="checkbox"
                      aria-label={'Assign draft to ' + unit.family}
                      checked={included}
                      disabled={inputDisabled}
                      onChange={(event) => {
                        setTargets(
                          event.target.checked
                            ? [...targets, identity]
                            : targets.filter((candidate) => !assigned([candidate], unit)),
                        );
                        setUnitId('');
                        setPage(0);
                      }}
                    />
                    <strong>{unit.family}</strong> · {included ? 'In draft' : 'Unchanged'} ·{' '}
                    {group.length} {group.length === 1 ? 'unit' : 'units'}
                  </label>
                  {source ? (
                    <details>
                      <summary>
                        {included ? 'Source' : 'Retains'} {source.name} ·{' '}
                        {source.sha256.slice(0, 10)}
                        {source.audit_sha256 && ' · Audit'}
                      </summary>
                      <div>
                        Checklist SHA-256 <code className="select-all">{source.sha256}</code>
                      </div>
                      {source.audit_sha256 && (
                        <div>
                          Audit SHA-256 <code className="select-all">{source.audit_sha256}</code>
                        </div>
                      )}
                      <div>{group.map((row) => row.part_number).join(', ')}</div>
                    </details>
                  ) : (
                    <p>
                      {unit.sections.includes('checklist') ? 'Source unknown' : 'Checklist omitted'}{' '}
                      · Sample only
                    </p>
                  )}
                </div>
              );
            })}
          </fieldset>
          <label className="book-field">
            Draft revision
            <input
              className="book-input"
              value={saved?.revision ?? revision}
              readOnly={inputDisabled}
              maxLength={32}
              placeholder="D1"
              onChange={(event) => setRevision(event.target.value)}
            />
          </label>
          <label className="book-field">
            Proposed checks
            <textarea
              className="book-input"
              rows={5}
              maxLength={4096}
              value={saved?.checks.join('\n') ?? contents}
              readOnly={inputDisabled}
              placeholder="Enter one proposed check per line"
              onChange={(event) => {
                setContents(event.target.value);
                setPage(0);
              }}
            />
          </label>
          {saved ? (
            <button
              className="book-btn"
              type="button"
              onClick={() => {
                setSelected('');
                setTargets(
                  saved.targets.filter((target) =>
                    affected.some((unit) => assigned([target], unit)),
                  ),
                );
                setRevision('');
                setContents(saved.checks.join('\n'));
                setPage(0);
              }}
            >
              Copy to new draft
            </button>
          ) : (
            <>
              <p>
                {!targets.length
                  ? 'Select an aerial family to preview.'
                  : problem || 'Save to keep this exact text and family assignment.'}
              </p>
              <button
                className="book-btn"
                disabled={!drafts || !targets.length || !!problem || busy}
                type="button"
                onClick={save}
              >
                Save local revision
              </button>
            </>
          )}
          {(!drafts || error) && (
            <p role="status">
              Local revisions could not be saved. Your production templates are unchanged.
            </p>
          )}
        </div>
        <div className="book-sample-column">
          {sample ? (
            <>
              <label className="book-field">
                Sample unit
                <select
                  className="book-input"
                  value={serial(sample)}
                  onChange={(event) => {
                    setUnitId(event.target.value);
                    setPage(0);
                  }}
                >
                  {affected.map((unit) => (
                    <option key={serial(unit)} value={serial(unit)}>
                      {unit.part_number} · {unit.family}
                      {orderLabel(unit)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="book-inspect-actions">
                {openOriginal && original && (
                  <button
                    className="book-text-btn"
                    type="button"
                    onClick={() => openOriginal({ serial: original.serial, index: original.index })}
                  >
                    Open retained pages for {sample.part_number}
                    {orderLabel(sample)}
                  </button>
                )}
                {openOriginal &&
                  !original &&
                  orderLabel(sample) &&
                  sample.sections.includes('checklist') && (
                    <p>
                      This serial repeats without a verified page match. Check the order manually
                      under Production checklists.
                    </p>
                  )}
                <button
                  type="button"
                  className="book-btn"
                  aria-haspopup="dialog"
                  onClick={() => full.current?.showModal()}
                >
                  Full page
                </button>
                {pageControls}
              </div>
              {sheet}
              <dialog ref={full} className="book-draft-full" aria-label="Full draft sample">
                <div className="book-inspect-actions">
                  {pageControls}
                  <button type="button" className="book-btn" onClick={() => full.current?.close()}>
                    Close
                  </button>
                </div>
                {sheet}
              </dialog>
            </>
          ) : (
            <p>Select an available model family to see a filled sample.</p>
          )}
        </div>
      </div>
    </>
  );
}
