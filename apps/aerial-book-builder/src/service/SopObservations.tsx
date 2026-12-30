import type { ProcedureStep } from './generated/types.gen';
import { LeanPhotoInput } from './LeanShared';
import { instructionLabels } from './instructionLabels';
import { answerResult } from './procedureWork';
import type { StepEntries } from './procedureRun';

export function SopObservation({
  step,
  language,
  index,
  run,
  update,
  disabled,
  reading,
}: {
  step: ProcedureStep;
  language: string;
  index: number;
  run: StepEntries;
  update: (modify: (old: StepEntries) => Partial<StepEntries>) => void;
  disabled: boolean;
  reading: (busy: boolean) => void;
}) {
  const { check } = step;
  if (!check) return null;
  const value = run.answers[index] ?? '';
  const result = answerResult(check, value);
  const labels = instructionLabels(language);
  const change = (text: string) =>
    update((old) => ({
      answers: { ...old.answers, [index]: text },
    }));
  const photo = run.proof[index];
  const picture = (
    <>
      <LeanPhotoInput
        original
        photo={photo}
        labels={labels}
        reading={reading}
        change={(file) => update((old) => ({ proof: { ...old.proof, [index]: file } }))}
      />
      <small>{labels.proofLimit}</small>
      {photo && !photo.alt.trim() && (
        <small role="status" className="lean-alert">
          {labels.captionRequired}
        </small>
      )}
    </>
  );
  return (
    <fieldset className="sop-observation lean-stack tight" disabled={disabled}>
      <div className="sop-answer">
        {check.kind === 'confirm' ? (
          <label className="lean-check">
            <input
              type="checkbox"
              disabled={disabled}
              checked={value === 'confirmed'}
              onChange={(e) => change(e.target.checked ? 'confirmed' : '')}
            />
            {labels.confirm}
          </label>
        ) : (
          <label>
            {labels.stepResult(index + 1)}
            {check.unit ? ' (' + check.unit + ')' : ''}
            {check.kind === 'pass' || check.kind === 'choice' ? (
              <select disabled={disabled} value={value} onChange={(e) => change(e.target.value)}>
                <option value="">{labels.choose}</option>
                {check.kind === 'pass' ? (
                  <>
                    <option value="pass">{labels.pass}</option>
                    <option value="fail">{labels.fail}</option>
                  </>
                ) : (
                  check.options?.map((option, n) => (
                    <option key={option} value={option}>
                      {step.choices?.[n] ?? option}
                    </option>
                  ))
                )}
              </select>
            ) : (
              <input
                disabled={disabled}
                inputMode={check.kind === 'measure' ? 'decimal' : 'text'}
                maxLength={1200}
                value={value}
                onChange={(e) => change(e.target.value)}
              />
            )}
          </label>
        )}
        {value && result !== 'pass' && (
          <span role="alert" className="lean-alert">
            {result === 'fail' ? labels.failed : labels.invalid}
          </span>
        )}
      </div>
      {step.require_photo && picture}
      <details open={run.comments[index] || (!step.require_photo && photo) ? true : undefined}>
        <summary>
          {labels.comment}
          {!step.require_photo ? ' · ' + labels.checkPhoto : ''}
        </summary>
        <div className="lean-stack tight">
          <label>
            {labels.comment} · {labels.step} {index + 1}
            <textarea
              maxLength={1200}
              rows={2}
              value={run.comments[index] ?? ''}
              onChange={(e) => {
                const comment = e.target.value;
                update((old) => ({
                  comments: { ...old.comments, [index]: comment },
                }));
              }}
            />
          </label>
          {!step.require_photo && picture}
        </div>
      </details>
    </fieldset>
  );
}
