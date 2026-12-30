import { issueText } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import type { ProcedureContent, SopCoverNotes, SopCoverSection } from '../generated/types.gen';
import { useLeanTask } from '../leanHooks';
import type { ReadWord } from '../procedureImport/source';
import { fromSteps, fromWord, mergeNotes } from './cover';

type Props = {
  draft: ProcedureContent;
  change: (notes: SopCoverNotes) => void;
  readWord?: ReadWord;
};
type Options = { draft: ProcedureContent; sections: SopCoverSection[]; selected: number[] };

export default function CoverTools({ draft, change, readWord }: Props) {
  const t = useUiText();
  const [options, set] = useState<Options>();
  const [error, warn] = useState('');
  const task = useLeanTask();
  const previous = draft.paper?.cover_notes?.sections ?? [];
  const picks = options?.sections.filter((item) => options.selected.includes(item.position)) ?? [];
  const stale = options && draft !== options.draft;
  function review(sections: SopCoverSection[]) {
    warn('');
    task.clearError();
    set({
      draft,
      sections,
      selected: sections
        .filter((item) => !previous.some((saved) => saved.position === item.position))
        .map((item) => item.position),
    });
  }
  function apply() {
    if (stale || !picks.length || task.busy) return;
    try {
      change(mergeNotes(draft, picks, t));
      set(undefined);
      warn('');
    } catch (reason) {
      warn(reason instanceof Error ? issueText(reason, t) : t('Check the selected sections.'));
    }
  }
  return (
    <details className="lean-panel">
      <summary>{t('Prepare cover notes from steps or Word')}</summary>
      <div className="lean-stack tight">
        <p>
          {t(
            'Start with matching step details, warnings and results. Check the source of each note. Edit the wording after adding it.',
          )}
        </p>
        <div className="lean-actions">
          <button type="button" disabled={task.busy} onClick={() => review(fromSteps(draft))}>
            {t('Suggest cover notes')}
          </button>
        </div>
        {readWord && (
          <>
            <label>
              {t('Import Word cover text')}
              <input
                type="file"
                accept=".docx"
                disabled={task.busy}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) {
                    set(undefined);
                    warn('');
                    void task.run(async (signal) => fromWord(await readWord(file, signal)), review);
                  }
                }}
              />
            </label>
            <small>
              {t(
                'Use one to seven heading and note pairs in two table columns or alternating paragraphs. Only text is imported. The original layout and pictures stay in Word.',
              )}
            </small>
          </>
        )}
        {task.busy && <p role="status">{t('Reading Word cover…')}</p>}
        {options && (
          <>
            {stale ? (
              <p role="alert">{t('The draft changed. Prepare the notes again.')}</p>
            ) : !options.sections.length ? (
              <p role="status">
                {t('No matching excerpts yet. Complete the steps or write your own notes.')}
              </p>
            ) : (
              options.sections.map((item) => {
                const before = previous.find((saved) => saved.position === item.position);
                return (
                  <div key={item.position} className="lean-stack tight">
                    <label className="lean-check">
                      <input
                        type="checkbox"
                        checked={options.selected.includes(item.position)}
                        onChange={(event) => {
                          set({
                            ...options,
                            selected: event.target.checked
                              ? [...options.selected, item.position]
                              : options.selected.filter((n) => n !== item.position),
                          });
                          warn('');
                        }}
                      />
                      {item.position}. <bdi>{item.heading}</bdi> ·{' '}
                      {item.quote
                        ? t('Step') +
                          ' ' +
                          item.quote.step +
                          ' · ' +
                          (item.quote.label ?? item.quote.field)
                        : t('Word text')}
                    </label>
                    {before && (
                      <small>
                        {t('Replaces')} {before.heading} · <bdi>{before.text}</bdi>
                      </small>
                    )}
                    <p dir="auto" style={{ whiteSpace: 'pre-wrap' }}>
                      {item.text}
                    </p>
                  </div>
                );
              })
            )}
            <div className="lean-actions">
              <button type="button" disabled={!!stale || !picks.length} onClick={apply}>
                {t('Use selected notes')}
              </button>
              <button
                type="button"
                onClick={() => {
                  set(undefined);
                  warn('');
                }}
              >
                {t('Discard suggestions')}
              </button>
            </div>
          </>
        )}
        {(error || task.error) && <p role="alert">{error || task.error}</p>}
        <small>
          {t(
            'After approval, choose Print preview and Save editable Word in the source language to include these notes.',
          )}
        </small>
      </div>
    </details>
  );
}
