import { useUiText, type UiText } from './interfaceLanguage';
import { useRef, useState } from 'react';
import { ClipboardCopy, GripVertical, ListPlus, Plus, Trash2 } from 'lucide-react';
import type { ProcedureContent, ProcedureStep, SopLink, SopPerson } from './generated/types.gen';
import { lean, type LeanOwner } from './leanClient';
import { useLeanData } from './leanHooks';
import { LeanLoading, LeanPager } from './LeanShared';
import { plannedTime, timeLabel } from './sopAuthor';
import { FormattedField } from './procedureFormatting/FormattedField';
import { outlineCommand } from './procedureEditor/navigation';

function missingText(step: ProcedureStep, t: UiText) {
  if (!step.title.trim()) return t('Step title');
  if (!step.instruction.trim()) return t('Instruction');
  if (!step.expected.trim()) return t('Expected result');
}

export function StepOutline({
  draft,
  active,
  choose,
  move,
  copy,
  insert,
}: {
  draft: ProcedureContent;
  active: number;
  choose: (at: number) => void;
  move: (from: number, to: number) => void;
  copy: () => void;
  insert: () => void;
}) {
  const t = useUiText();
  const dragging = useRef<{ index: number; steps: ProcedureStep[] } | null>(null);
  const total = plannedTime(draft.steps);
  const perPart = draft.steps.reduce((n, s) => n + (s.seconds_per_part ?? 0), 0);
  const full = draft.steps.length >= 40;
  return (
    <nav className="sop-outline lean-panel lean-stack" aria-label={t('Step order')}>
      <div className="lean-line">
        <h3>
          {t('Steps ·')} {draft.steps.length}
        </h3>
        <button type="button" onClick={insert} disabled={full}>
          <ListPlus size={15} />
          {t('Insert after')}
        </button>
      </div>
      {total > 0 && (
        <p>
          <b>{timeLabel(total)}</b> {t('for one part')}
          {perPart > 0 && ' · + ' + timeLabel(perPart) + ' ' + t('each extra')}
        </p>
      )}
      <div className="sop-step-list">
        {draft.steps.map((step, index) => {
          const missing = missingText(step, t);
          return (
            <button
              key={index}
              type="button"
              draggable
              aria-pressed={active === index}
              aria-current={active === index ? 'step' : undefined}
              aria-keyshortcuts="ArrowUp ArrowDown Home End Alt+ArrowUp Alt+ArrowDown"
              tabIndex={active === index ? 0 : -1}
              onClick={() => choose(index)}
              onDragStart={(e) => {
                dragging.current = { index, steps: draft.steps };
                e.dataTransfer.setData('application/x-companion-step', String(index));
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragOver={(e) => {
                if (dragging.current?.steps === draft.steps) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  e.currentTarget.dataset.drop = 'true';
                }
              }}
              onDragLeave={(e) => {
                delete e.currentTarget.dataset.drop;
              }}
              onDragEnd={(e) => {
                dragging.current = null;
                delete e.currentTarget.dataset.drop;
              }}
              onDrop={(e) => {
                delete e.currentTarget.dataset.drop;
                const source = dragging.current;
                dragging.current = null;
                if (!source || source.steps !== draft.steps) return;
                e.preventDefault();
                move(source.index, index);
              }}
              onKeyDown={(e) => {
                const command = outlineCommand(draft.steps.length, index, e);
                if (!command) return;
                e.preventDefault();
                const next = command.to;
                if (next === index) return;
                const target = e.currentTarget.parentElement?.querySelectorAll('button')[next];
                if (command.move) move(index, next);
                else choose(next);
                target?.focus();
              }}
            >
              <GripVertical size={15} />
              <span>{index + 1}</span>
              <span>
                {step.title.trim() || t('Name this step')}
                {step.critical && <strong> {t('· Critical')}</strong>}
                {missing && (
                  <small className="lean-caution">
                    {' '}
                    · {t('Complete before saving')} · {missing}
                  </small>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <div className="lean-actions">
        <button type="button" onClick={copy} disabled={full}>
          <ClipboardCopy size={15} />
          {t('Copy step')}
        </button>
      </div>
      <small>
        {t('Edit step')} · ↑ ↓
        <br />
        {t('Drag a step or press Alt + ↑ or ↓ to move it. All languages move with it.')}
      </small>
    </nav>
  );
}

export function StepDetails({
  step,
  change,
}: {
  step: ProcedureStep;
  change: (partial: Partial<ProcedureStep>) => void;
}) {
  const t = useUiText();
  const fields = step.fields ?? [];
  const update = (index: number, value: Partial<(typeof fields)[number]>) =>
    change({ fields: fields.map((row, n) => (n === index ? { ...row, ...value } : row)) });
  const suggestions = (['Key points', 'Reasons why'] as const).filter(
    (name) => !fields.some((field) => field.label.trim().toLowerCase() === name.toLowerCase()),
  );
  function add(label: string) {
    change({ fields: [...fields, { label, text: '' }] });
  }
  return (
    <div className="lean-stack tight sop-support">
      <div className="lean-line">
        <h4>{t('What matters here?')}</h4>
        <small>
          {fields.length} {t('of 4 details')}
        </small>
      </div>
      {fields.map(({ label, text, marks }, index) => (
        <div key={index} className="sop-detail">
          <label>
            {t('Heading')} {index + 1}
            <input
              data-draft-field={'heading-' + index}
              value={label}
              required
              maxLength={96}
              placeholder={t('Tool to use')}
              onChange={(e) => update(index, { label: e.target.value })}
            />
          </label>
          <FormattedField
            data-draft-field={'detail-' + index}
            label={label || t('Detail') + ' ' + (index + 1)}
            rows={2}
            value={text}
            marks={marks}
            placeholder={
              label === 'Key points'
                ? t('Keep the blue mark in view.')
                : label === 'Reasons why'
                  ? t('It points to the edge to measure.')
                  : t('Describe the detail here.')
            }
            change={(value, next) =>
              update(index, { text: value, marks: next.length ? next : undefined })
            }
          />
          <button
            type="button"
            aria-label={t('Remove detail') + ' ' + (index + 1)}
            onClick={() => change({ fields: fields.filter((_, n) => index !== n) })}
          >
            <Trash2 size={15} />
          </button>
        </div>
      ))}
      {fields.length < 4 && (
        <div className="lean-actions">
          {suggestions.map((name) => (
            <button key={name} type="button" onClick={() => add(name)}>
              <Plus size={15} />
              {t(name)}
            </button>
          ))}
          <button type="button" onClick={() => add('')}>
            <Plus size={15} />
            {t('Custom field')}
          </button>
        </div>
      )}
      <div className="lean-fields">
        <label>
          {t('Time per step (seconds)')}
          <input
            type="number"
            min={1}
            max={86400}
            step={1}
            placeholder="30"
            value={step.planned_seconds ?? ''}
            onChange={(e) =>
              change({ planned_seconds: e.target.value ? Number(e.target.value) : null })
            }
          />
        </label>
        <label>
          {t('Plus seconds per part')}
          <input
            type="number"
            min={1}
            max={86400}
            step={1}
            placeholder="5"
            value={step.seconds_per_part ?? ''}
            onChange={(e) =>
              change({ seconds_per_part: e.target.value ? Number(e.target.value) : null })
            }
          />
        </label>
      </div>
    </div>
  );
}

export function LinkPicker({
  owner,
  site,
  id,
  current,
  choose,
}: {
  owner: LeanOwner;
  site?: string | null;
  id: string;
  current?: SopLink | null;
  choose: (link: SopLink | null) => void;
}) {
  const t = useUiText();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const list = useLeanData(
    owner,
    lean.procedures,
    { search: search.trim(), offset, show: 'approved', ...(site ? { site } : {}) },
    open,
  );
  return (
    <div className="lean-stack tight">
      <div className="lean-actions">
        <button
          type="button"
          data-draft-field="link"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {current ? t('Change link') : t('Link a procedure')}
        </button>
        {current && (
          <>
            <strong>
              {current.procedure_id} {t('· Revision')} {current.revision}
            </strong>
            <button type="button" onClick={() => choose(null)}>
              {t('Remove link')}
            </button>
          </>
        )}
      </div>
      {open && (
        <>
          <label>
            {t('Find an approved procedure')}
            <input
              type="search"
              maxLength={96}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setOffset(0);
              }}
            />
          </label>
          <small>
            {t('Link the exact approved revision. A later revision will be flagged for review.')}
          </small>
          {list.data ? (
            <div className="lean-stack tight">
              {!list.data.items.some((i) => i.procedure_id !== id && i.status === 'approved') && (
                <p>{t('No other approved procedures on this page.')}</p>
              )}
              {list.data.items
                .filter((item) => item.procedure_id !== id && item.status === 'approved')
                .map((item) => (
                  <button
                    type="button"
                    className="lean-link"
                    key={item.procedure_id}
                    onClick={() => {
                      choose({ procedure_id: item.procedure_id, revision: item.revision });
                      setOpen(false);
                    }}
                  >
                    {item.procedure_id} · {item.title} {t('· Revision')} {item.revision}
                  </button>
                ))}
              <LeanPager
                offset={offset}
                size={30}
                next={list.data.next_offset}
                onPage={setOffset}
              />
            </div>
          ) : (
            <LeanLoading {...list} />
          )}
        </>
      )}
    </div>
  );
}

function personLabel(person: SopPerson, t: UiText) {
  return person.name
    ? person.name + ' · ' + person.sid.split('-').at(-1)
    : t('Account ending in') + ' ' + person.sid.split('-').at(-1);
}

export function PickSupervisor({
  owner,
  site,
  value,
  change,
  label,
  exclude = [],
}: {
  owner: LeanOwner;
  site?: string | null;
  value: string;
  change: (sid: string) => void;
  label: string;
  exclude?: string[];
}) {
  const t = useUiText();
  const list = useLeanData(owner, lean.sopReviewers, site ? { scope: { folder: site } } : {});
  if (!list.data) return <LeanLoading {...list} />;
  const choices = list.data.people.filter((p) => !exclude.includes(p.sid));
  return (
    <label>
      {label}
      <select value={value} required onChange={(e) => change(e.target.value)}>
        <option value="">{t('Choose a supervisor')}</option>
        {value && !choices.some((p) => p.sid === value) && (
          <option value={value} disabled>
            {t('Unavailable · choose another person')}
          </option>
        )}
        {choices.map((p) => (
          <option key={p.sid} value={p.sid}>
            {personLabel(p, t)}
            {p.sid === owner.context.actor_sid ? ' ' + t('(you)') : ''}
          </option>
        ))}
      </select>
      {!choices.length && (
        <small>
          {t('No other supervisor is available. Ask an administrator to check Procedures access.')}
        </small>
      )}
    </label>
  );
}
