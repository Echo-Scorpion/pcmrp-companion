import { formatUi } from './interfaceLanguage/issue';
import { useUiText, type UiText } from './interfaceLanguage';
import { useState } from 'react';
import { Check, CircleAlert } from 'lucide-react';
import type {
  ProcedureContent,
  SopCoverNotes,
  SopCoverQuote,
  SopCoverSection,
} from './generated/types.gen';
import { coverPresets, coverSuggestions, sectionProblem } from './sopCoverWork';
import CoverTools from './procedureManuals/CoverTools';
import type { ReadWord } from './procedureImport/source';
import './sopCover.css';

function sourceName(quote: SopCoverQuote, t: UiText) {
  const name = {
    title: t('Title'),
    warning: t('Warning'),
    expected: t('Expected result'),
    detail: quote.label,
  };
  return t('Step') + ' ' + quote.step + ' · ' + name[quote.field];
}

export function SopCoverReview({ content }: { content: ProcedureContent }) {
  const t = useUiText();
  const notes = content.paper?.cover_notes;
  if (!notes) return null;
  return (
    <section className="sop-cover-review lean-stack tight">
      <h4>
        {t('Cover notes ·')} {notes.language}
      </h4>
      {notes.sections.map((item) => (
        <div key={item.position}>
          <b lang={notes.language} dir="auto">
            {item.heading}
          </b>
          <span className="lean-muted">
            {' '}
            · {item.quote ? sourceName(item.quote, t) : t('Author text')}
          </span>
          <p lang={notes.language} dir="auto">
            {item.text}
          </p>
        </div>
      ))}
    </section>
  );
}

function ResetNotes({ label, reset }: { label: string; reset: () => void }) {
  const t = useUiText();
  const [confirm, setConfirm] = useState(false);
  return confirm ? (
    <div className="lean-actions">
      <span>{t('Remove this text from the draft?')}</span>
      <button type="button" onClick={reset}>
        {t('Remove')}
      </button>
      <button type="button" onClick={() => setConfirm(false)}>
        {t('Keep')}
      </button>
    </div>
  ) : (
    <button type="button" onClick={() => setConfirm(true)}>
      {label}
    </button>
  );
}

type EditorProps = {
  readWord?: ReadWord;
  draft: ProcedureContent;
  change: (notes: SopCoverNotes | undefined) => void;
};

export function SopCoverEditor({ draft, change, readWord }: EditorProps) {
  const t = useUiText();
  const [position, choose] = useState(1);
  const notes = draft.paper?.cover_notes;
  const sections = notes?.sections ?? [];
  const preset = coverPresets[position - 1];
  const saved = sections.find((item) => item.position === position);
  const entry: SopCoverSection = saved ?? { position, heading: preset.heading, text: '' };
  const problem = saved && sectionProblem(draft, saved, t);

  function edit(next?: SopCoverSection) {
    const updated = sections.filter((item) => item.position !== position);
    if (next && (next.text || next.heading !== preset.heading)) updated.push(next);
    updated.sort((a, b) => a.position - b.position);
    change(updated.length ? { language: draft.language, sections: updated } : undefined);
  }

  if (notes && (!draft.paper?.cover || notes.language !== draft.language))
    return (
      <div className="lean-stack tight">
        <p className="lean-caution">
          {!draft.paper?.cover
            ? t('Turn the cover back on or remove its notes before saving.')
            : formatUi(
                t(
                  'The source language changed. Restore {language} or remove these notes before starting a new cover.',
                ),
                { language: notes.language },
              )}
        </p>
        <SopCoverReview content={draft} />
        <div className="lean-actions">
          <ResetNotes label={t('Remove cover notes')} reset={() => change(undefined)} />
        </div>
      </div>
    );

  const suggestions = coverSuggestions(draft, position);
  return (
    <section className="sop-cover-edit lean-stack tight" aria-label={t('Cover notes')}>
      <div className="lean-line">
        <h4>
          {t('Cover notes ·')} {draft.language}
        </h4>
        <span className="lean-muted">
          {sections.length} {t('of 7 sections used')}
        </span>
      </div>
      <p>
        {t(
          'Choose a section and write a short note or use wording from a step. Rename any heading. Only the original language includes these notes. Keep all instructions in the steps.',
        )}
      </p>
      <CoverTools draft={draft} change={change} readWord={readWord} />
      <div className="sop-cover-columns">
        <div className="sop-cover-list" role="group" aria-label={t('Cover sections')}>
          {coverPresets.map(({ heading }, n) => {
            const item = sections.find((value) => value.position === n + 1);
            const invalid = item && sectionProblem(draft, item, t);
            return (
              <button
                type="button"
                key={heading}
                aria-pressed={position === n + 1}
                onClick={() => choose(n + 1)}
              >
                <span dir="auto">{item?.heading.trim() || t(heading)}</span>
                {invalid ? (
                  <CircleAlert size={16} aria-label={t('Needs review')} />
                ) : (
                  item && <Check size={16} aria-label={t('Included')} />
                )}
              </button>
            );
          })}
        </div>
        <div className="lean-stack tight" key={position}>
          <label>
            {formatUi(t('{section} heading'), { section: t(preset.heading) })}
            <input
              dir="auto"
              maxLength={96}
              value={entry.heading}
              onChange={(e) => edit({ ...entry, heading: e.target.value })}
            />
          </label>
          <label>
            {formatUi(t('{section} notes'), { section: t(preset.heading) })}
            <textarea
              rows={3}
              dir="auto"
              maxLength={1200}
              placeholder={t(preset.hint)}
              value={entry.text}
              onChange={(e) => edit({ ...entry, text: e.target.value, quote: null })}
            />
          </label>
          {problem && <p className="lean-caution">{problem}</p>}
          {saved && (
            <div className="lean-line">
              <span className="lean-muted">
                {entry.quote ? sourceName(entry.quote, t) : t('Author text')}
              </span>
              <ResetNotes label={t('Reset section')} reset={() => edit()} />
            </div>
          )}
          {suggestions.map(({ quote, text }) => (
            <div
              className="sop-cover-suggestion"
              key={JSON.stringify([quote.step, quote.field, quote.label])}
            >
              <div>
                <small>{sourceName(quote, t)}</small>
                <p dir="auto">{text}</p>
              </div>
              <button
                type="button"
                disabled={!!entry.quote && entry.text === text && !problem}
                onClick={() => edit({ ...entry, quote, text })}
              >
                {entry.quote && entry.text === text && !problem
                  ? t('In use')
                  : entry.text
                    ? t('Replace with excerpt')
                    : t('Use excerpt')}
              </button>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
