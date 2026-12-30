import { issueText } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { ChevronLeft, ChevronRight, Image, ZoomIn, ZoomOut } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type Ref } from 'react';
import type { ProcedureContent } from '../generated/types.gen';
import {
  canFill,
  joinNext,
  rowProblem,
  splitStep,
  splitLongInstructions,
  type Placement,
} from './mapping';
import { unitNames, type ImportRow, type Source } from './source';

type Props = {
  draft: ProcedureContent;
  titleInput: Ref<HTMLInputElement>;
  source: Source;
  at: number;
  change: (source: Source, at: number) => void;
  review: (placement: Placement) => void;
};

function Original({ row, kind }: { row: ImportRow; kind: Source['kind'] }) {
  const t = useUiText();
  const [zoom, setZoom] = useState(false);
  const part = row.parts[0];
  const photo = part.photo;
  const label =
    t(unitNames[kind]) +
    ' ' +
    part.number +
    (row.parts.length > 1 ? '–' + row.parts.at(-1)!.number : '');
  return (
    <section className="pi-original lean-stack tight" aria-label={t('Source preview')}>
      <div className="lean-line">
        <h3>{label}</h3>
        {photo && (
          <button type="button" onClick={() => setZoom(!zoom)}>
            {zoom ? <ZoomOut size={15} aria-hidden /> : <ZoomIn size={15} aria-hidden />}
            {zoom ? t('Fit page') : t('Actual size')}
          </button>
        )}
      </div>
      {kind === 'docx' && (
        <small>
          {t('Word text only. Check tables and any omitted images against the document.')}
        </small>
      )}
      {part.issue && <p className="lean-caution">{t(part.issue)}</p>}
      {photo && (
        <div
          className="pi-page"
          data-zoom={zoom}
          tabIndex={0}
          role="region"
          aria-label={t('Page photo')}
        >
          <img
            src={'data:' + photo.mime + ';base64,' + photo.data}
            alt={t('Preview of') + ' ' + label.toLowerCase()}
          />
        </div>
      )}
      {part.text.trim() ? (
        <div className="pi-text" tabIndex={0} role="region" aria-label={t('Original text')}>
          {row.parts.map((p) => (
            <p dir="auto" key={p.number}>
              {p.text}
            </p>
          ))}
        </div>
      ) : (
        <p className="lean-caution">
          {t('No readable text. Type the instruction and expected result from this page.')}
        </p>
      )}
      {kind === 'pdf' && (
        <small>
          {t(
            'Check the order, numbers and warnings against the original. The photo is a reduced copy.',
          )}
        </small>
      )}
    </section>
  );
}

function StepList({
  source,
  at,
  choose,
  toggle,
}: {
  source: Source;
  at: number;
  choose: (i: number) => void;
  toggle: (i: number) => void;
}) {
  const t = useUiText();
  const current = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = current.current;
    const list = row?.parentElement;
    if (!row || !list) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }, [at]);
  return (
    <nav
      className="pi-list"
      aria-label={t('Steps in file')}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const index = at + (e.key === 'ArrowDown' ? 1 : -1);
        if (index < 0 || index >= source.rows.length) return;
        choose(index);
        requestAnimationFrame(() => current.current?.querySelector('button')?.focus());
      }}
    >
      {source.rows.map((item, i) => (
        <div key={i} ref={i === at ? current : null} data-current={i === at}>
          <input
            type="checkbox"
            tabIndex={at === i ? 0 : -1}
            checked={item.selected}
            aria-label={t('Include step') + ' ' + (i + 1)}
            onChange={() => toggle(i)}
          />
          <button
            type="button"
            tabIndex={at === i ? 0 : -1}
            aria-current={at === i ? 'step' : undefined}
            onClick={() => choose(i)}
          >
            <span>
              {i + 1} · {item.title || t('Untitled')}
            </span>
            {rowProblem(item) ? (
              <small className="lean-alert">{t('Needs editing')}</small>
            ) : (
              item.includePhoto && (
                <small>
                  <Image size={13} aria-hidden /> {t('Page photo')}
                </small>
              )
            )}
          </button>
        </div>
      ))}
    </nav>
  );
}

export function FileEditor({ source, at, change, review, draft, titleInput }: Props) {
  const t = useUiText();
  const [placement, setPlacement] = useState<Placement>(canFill(draft) ? 'fill' : 'append');
  const instruction = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState('');
  const { rows } = source;
  const row = rows[at];
  const issue = rowProblem(row, t);
  const selected = rows.filter((r) => r.selected);
  const firstIssue = rows.findIndex((r) => r.selected && rowProblem(r));
  const capacity = 40 - draft.steps.length + Number(placement === 'fill');
  const count = selected.length;
  const allPhotos = selected.filter((r) => r.parts[0].photo);
  const withPhotos = allPhotos.every((r) => r.includePhoto);
  const tooMany = count > capacity;
  function update(values: Partial<ImportRow>, index = at) {
    setError('');
    change({ ...source, rows: rows.map((r, i) => (i === index ? { ...r, ...values } : r)) }, at);
  }
  function select(test: (index: number) => boolean) {
    setError('');
    change({ ...source, rows: rows.map((r, i) => ({ ...r, selected: test(i) })) }, at);
  }
  function choose(index: number) {
    setError('');
    change(source, index);
  }
  function reshape(mode: 'split' | 'join' | 'long') {
    try {
      if (mode === 'long') {
        const next = splitLongInstructions(source);
        setError('');
        change(
          next,
          rows.findIndex((r) => r.selected && r.instruction.length > 1200),
        );
        return;
      }
      const next =
        mode === 'split'
          ? splitStep(source, at, instruction.current?.selectionStart ?? 0)
          : joinNext(source, at);
      setError('');
      change(next, at);
    } catch (reason) {
      if (reason instanceof Error) setError(issueText(reason, t));
    }
  }
  return (
    <>
      <div className="lean-line pi-tools">
        <div className="lean-actions">
          <button type="button" onClick={() => select(() => true)}>
            {t('Select all')}
          </button>
          <button type="button" onClick={() => select(() => false)}>
            {t('Select none')}
          </button>
          <button type="button" onClick={() => select((i) => i === at)}>
            {t('Only this step')}
          </button>
          {capacity > 0 && rows.length > capacity && (
            <button type="button" onClick={() => select((i) => i < capacity)}>
              {t('First')} {capacity} {t('steps')}
            </button>
          )}
          {selected.some((r) => r.instruction.length > 1200) && (
            <button type="button" onClick={() => reshape('long')}>
              {t('Split long instructions')}
            </button>
          )}
          {allPhotos.length > 1 && (
            <button
              type="button"
              onClick={() =>
                change(
                  {
                    ...source,
                    rows: rows.map((r) =>
                      r.selected && r.parts[0].photo ? { ...r, includePhoto: !withPhotos } : r,
                    ),
                  },
                  at,
                )
              }
            >
              {withPhotos ? t('Omit selected photos') : t('Attach selected photos')}
            </button>
          )}
        </div>
        <b aria-live="polite">
          {count} {t('of')} {rows.length} {t('selected')}
        </b>
      </div>

      <div className="pi-columns">
        <StepList
          source={source}
          at={at}
          choose={choose}
          toggle={(i) => update({ selected: !rows[i].selected }, i)}
        />
        <div className="pi-edit lean-stack">
          <div className="pi-nav">
            <button
              type="button"
              aria-label={t('Previous step')}
              disabled={at === 0}
              onClick={() => choose(at - 1)}
            >
              <ChevronLeft size={16} aria-hidden />
            </button>
            <select
              aria-label={t('Step in source')}
              value={at}
              onChange={(e) => choose(Number(e.target.value))}
            >
              {rows.map((r, i) => (
                <option key={i} value={i}>
                  {t('Step')} {i + 1} {t('of')} {rows.length} · {r.title || t('Untitled')}
                  {r.selected ? '' : ' ' + t('· skipped')}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label={t('Next step')}
              disabled={at === rows.length - 1}
              onClick={() => choose(at + 1)}
            >
              <ChevronRight size={16} aria-hidden />
            </button>
            <label className="lean-check">
              <input
                type="checkbox"
                checked={row.selected}
                onChange={(e) => update({ selected: e.target.checked })}
              />{' '}
              {t('Include this step')}
            </label>
          </div>

          <div className="pi-compare">
            <Original key={at} kind={source.kind} row={row} />
            <section className="lean-stack tight pi-row" aria-label={t('Editable step')}>
              <label>
                <span className="lean-line">
                  {t('Step title')}
                  <small aria-hidden>{row.title.length}/96</small>
                </span>
                <input
                  ref={titleInput}
                  aria-label={t('Step title')}
                  autoComplete="off"
                  value={row.title}
                  dir="auto"
                  onChange={(e) => update({ title: e.target.value })}
                />
              </label>
              <label>
                <span className="lean-line">
                  {t('Instruction')}
                  <small aria-hidden>{row.instruction.length}/1,200</small>
                </span>
                <textarea
                  aria-label={t('Instruction')}
                  dir="auto"
                  ref={instruction}
                  rows={5}
                  value={row.instruction}
                  placeholder={t('Describe what to do.')}
                  onChange={(e) => update({ instruction: e.target.value })}
                />
              </label>
              <div className="lean-actions">
                <button type="button" onClick={() => reshape('split')}>
                  {t('Split at cursor')}
                </button>
                {at + 1 < rows.length &&
                  (source.kind !== 'pdf' || rows[at + 1].parts[0] === row.parts[0]) && (
                    <button type="button" onClick={() => reshape('join')}>
                      {t('Join with next step')}
                    </button>
                  )}
              </div>
              {row.instruction.length > 1200 && (
                <small>
                  {t(
                    'Splitting keeps the warning, expected result and photo on the first step. Review every new step.',
                  )}
                </small>
              )}
              {error && (
                <p role="alert" className="lean-problem">
                  {error}
                </p>
              )}
              <label>
                {t('Warning (optional)')}
                <textarea
                  aria-label={t('Warning (optional)')}
                  dir="auto"
                  rows={2}
                  value={row.warning}
                  placeholder={t('Add any safety warning from the original.')}
                  onChange={(e) => update({ warning: e.target.value })}
                />
              </label>
              <label>
                {t('Expected result')}
                <textarea
                  aria-label={t('Expected result')}
                  dir="auto"
                  rows={2}
                  value={row.expected}
                  placeholder={t('Enter what the operator should see.')}
                  onChange={(e) => update({ expected: e.target.value })}
                />
              </label>
              {row.parts[0].photo && (
                <>
                  <label className="lean-check">
                    <input
                      type="checkbox"
                      checked={row.includePhoto}
                      onChange={(e) => update({ includePhoto: e.target.checked })}
                    />
                    {t('Attach this page as a photo')}
                  </label>
                  {row.includePhoto && (
                    <label>
                      {t('Photo description')}
                      <input
                        aria-label={t('Photo description')}
                        dir="auto"
                        autoComplete="off"
                        value={row.caption}
                        onChange={(e) => update({ caption: e.target.value })}
                      />
                    </label>
                  )}
                </>
              )}
              {issue && (
                <p className="lean-caution" role="status">
                  {issue}
                </p>
              )}
            </section>
          </div>
        </div>
      </div>
      <footer className="pi-footer pi-mapping-footer">
        <div className="lean-actions">
          {canFill(draft) ? (
            <label>
              <select
                aria-label={t('Placement')}
                value={placement}
                onChange={(e) => setPlacement(e.target.value as Placement)}
              >
                <option value="fill">
                  {t('Fill blank step')} {draft.steps.length}
                </option>
                <option value="append">
                  {t('Append after step')} {draft.steps.length}
                </option>
              </select>
            </label>
          ) : (
            <b>
              {t('Append after step')} {draft.steps.length}
            </b>
          )}
          {firstIssue !== -1 ? (
            <button type="button" className="lean-link" onClick={() => choose(firstIssue)}>
              {t('Fix step')} {firstIssue + 1} {t('before review')}
            </button>
          ) : null}
          {tooMany ? (
            <p className="lean-alert" role="alert">
              {t('Only {count} more steps fit. Select fewer or start a new procedure.').replace(
                '{count}',
                String(capacity),
              )}
            </p>
          ) : (
            <small className="pi-space">
              {t('Room for')} {capacity} {capacity === 1 ? t('more step') : t('more steps')}
            </small>
          )}
        </div>
        <button
          className="lean-primary"
          type="button"
          disabled={!count || tooMany || firstIssue !== -1}
          onClick={() => review(placement)}
        >
          {t('Review')} {count} {count === 1 ? t('step') : t('steps')}
        </button>
      </footer>
    </>
  );
}
