import type { ProcedureContent, ProcedureStep, StepText } from '../service/generated/types.gen';
import { editMarks } from '../service/procedureFormatting/format';
import { useUiText } from '../service/interfaceLanguage';
import { stepCaptions } from '../service/sopAuthor';
import { useWords } from './labels';

const requirements = {
  measure: 'Measurement',
  text: 'Written result',
  choice: 'Choose from a list',
  confirm: 'Tick to confirm',
} as const;

// Preserve checks and supporting details that cannot be represented by a pass/fail switch.
export function PriorStep({ step }: { step: ProcedureStep }) {
  const { check, photo } = step;
  const t = useWords(),
    ui = useUiText();
  return (
    <>
      {photo && ['image/jpeg', 'image/png'].includes(photo.mime) && (
        <figure className="mobile-file">
          <img src={'data:' + photo.mime + ';base64,' + photo.data} alt={photo.alt} />
          <figcaption>{photo.alt}</figcaption>
        </figure>
      )}
      {step.fields?.map(({ label, text }, i) => (
        <p key={i}>
          <strong>{label}</strong> · {text}
        </p>
      ))}
      {check && check.kind !== 'pass' && (
        <div>
          <strong>
            {ui('Required check')} · {ui(requirements[check.kind])}
            {step.critical ? ' · ' + t('critical') : ''}
          </strong>
          {check.kind === 'measure' && (
            <p>
              {ui('Minimum')} {check.minimum} · {ui('Maximum')} {check.maximum} {check.unit}
            </p>
          )}
          {check.options?.length ? <p>{check.options.join(' · ')}</p> : null}
        </div>
      )}
    </>
  );
}

export function Translations({
  content,
  at,
  change,
}: {
  content: ProcedureContent;
  at: number;
  change: (next: ProcedureContent) => void;
}) {
  const ui = useUiText(),
    t = useWords();
  const source = content.steps[at];
  return content.translations?.map((translation, language) => {
    const value = translation.steps[at];
    function set(fields: Partial<StepText>) {
      change({
        ...content,
        translations: content.translations?.map((entry, n) =>
          n === language
            ? {
                ...entry,
                steps: entry.steps.map((step, i) => (i === at ? { ...step, ...fields } : step)),
              }
            : entry,
        ),
      });
    }
    return (
      <details className="mobile-panel" key={translation.language}>
        <summary>
          {ui('Translations')} · {translation.language}
        </summary>
        <div className="mobile-stack" lang={translation.language}>
          <label>
            {t('stepTitle')} · {translation.language}
            <input
              dir="auto"
              maxLength={96}
              value={value.title}
              onChange={(e) => set({ title: e.target.value })}
            />
          </label>
          <label>
            {t('instruction')} · {translation.language}
            <textarea
              dir="auto"
              maxLength={1200}
              rows={4}
              value={value.instruction}
              onChange={(e) =>
                set({
                  instruction: e.target.value,
                  ...(value.instruction_marks?.length && {
                    instruction_marks: editMarks(
                      value.instruction,
                      e.target.value,
                      value.instruction_marks,
                      e.target.selectionStart,
                    ),
                  }),
                })
              }
            />
          </label>
          <label>
            {t('expected')} · {translation.language}
            <textarea
              dir="auto"
              maxLength={1200}
              rows={2}
              value={value.expected}
              onChange={(e) =>
                set({
                  expected: e.target.value,
                  ...(value.expected_marks?.length && {
                    expected_marks: editMarks(
                      value.expected,
                      e.target.value,
                      value.expected_marks,
                      e.target.selectionStart,
                    ),
                  }),
                })
              }
            />
          </label>
          {(source.warning || value.warning) && (
            <label>
              {t('warning')} · {translation.language}
              <textarea
                dir="auto"
                maxLength={1200}
                rows={2}
                value={value.warning ?? ''}
                onChange={(e) => set({ warning: e.target.value || null })}
              />
            </label>
          )}
          {stepCaptions(source).map((_, idx) => (
            <label key={idx}>
              {t('caption')} {idx + 1} · {translation.language}
              <input
                dir="auto"
                value={value.captions?.[idx] ?? ''}
                maxLength={96}
                onChange={(e) =>
                  set({
                    captions: stepCaptions(source).map((_, i) =>
                      i === idx ? e.target.value : (value.captions?.[i] ?? ''),
                    ),
                  })
                }
              />
            </label>
          ))}
        </div>
      </details>
    );
  });
}
