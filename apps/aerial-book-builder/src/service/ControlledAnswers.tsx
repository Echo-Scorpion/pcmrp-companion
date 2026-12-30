import { useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { ChevronLeft, ChevronRight, ListChecks } from 'lucide-react';
import { choices, limits, numberPattern, numeric, type Responses } from './controlledModel';
import { responseProgress } from './controlledLibrary';
import { ControlledDialog } from './ControlledDialog';
import { FieldSummary } from './ControlledFacts';
import type { ControlledField } from './generated/types.gen';

function FieldControl({
  field,
  value,
  description,
  invalid,
  change,
}: {
  field: ControlledField;
  value: string | boolean;
  description?: string;
  invalid: boolean;
  change: (v: string | boolean) => void;
}) {
  const name = field.key;
  const label = field.label + (field.required ? ' *' : '');
  const help = { 'aria-describedby': description, 'aria-invalid': invalid || undefined };
  if (field.kind === 'signoff')
    return (
      <label className="cd-check">
        <input
          type="checkbox"
          {...help}
          name={name}
          required={field.required}
          checked={value === true}
          onChange={(event) => change(event.target.checked)}
        />
        {label}
      </label>
    );
  const text = typeof value === 'string' ? value : '';
  const options = choices(field);
  if (field.kind === 'pass_fail')
    return (
      <fieldset className="cd-verdict" {...help}>
        <legend>{label}</legend>
        <div className="cd-actions">
          {options.map((option) => (
            <button
              key={option}
              type="button"
              className="workspace-button"
              aria-pressed={option === text}
              data-choice={option}
              onClick={() => change(option === text ? '' : option)}
            >
              {option}
            </button>
          ))}
          {text && (
            <button type="button" className="cd-link" onClick={() => change('')}>
              Clear answer
            </button>
          )}
        </div>
      </fieldset>
    );
  return (
    <label>
      {label}
      {options.length ? (
        <select
          {...help}
          name={name}
          required={field.required}
          value={text}
          onChange={(event) => change(event.target.value)}
        >
          <option value="">Select…</option>
          {options.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      ) : field.kind === 'text' ? (
        <textarea
          {...help}
          rows={2}
          name={name}
          required={field.required}
          maxLength={1000}
          value={text}
          onChange={(event) => change(event.target.value)}
        />
      ) : (
        <input
          {...help}
          name={name}
          type={field.kind === 'date' ? 'date' : 'text'}
          inputMode={
            field.kind === 'integer'
              ? 'numeric'
              : field.kind === 'measurement'
                ? 'decimal'
                : undefined
          }
          pattern={numeric(field) ? numberPattern(field.kind) : undefined}
          title={
            field.kind === 'measurement'
              ? 'Use digits and a decimal point, without units'
              : field.kind === 'integer'
                ? 'Enter a whole number'
                : undefined
          }
          required={field.required}
          maxLength={25}
          value={text}
          onChange={(event) => change(event.target.value)}
        />
      )}
    </label>
  );
}

export function FormLayout({ fields }: { fields: ControlledField[] }) {
  return (
    <section aria-label="Form layout" className="cd-stack">
      <h3>
        {fields.length} response {fields.length === 1 ? 'field' : 'fields'}
      </h3>
      <ol className="cd-field-list">
        {fields.map((field) => (
          <li key={field.key}>
            <strong>{field.label}</strong> <FieldSummary field={field} />
            {field.hint && <p>{field.hint}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}

export type AnswerFocus = { focus: (field: ControlledField) => void };

function invalidHint(kind: ControlledField['kind']) {
  switch (kind) {
    case 'integer':
      return 'Enter a whole number with up to 15 digits.';
    case 'measurement':
      return 'Use up to 15 digits before the decimal point and 8 after it. Leave out units.';
    case 'date':
      return 'Enter a calendar date.';
    case 'text':
      return 'Use up to 1,000 characters of plain text. Remove paths, links, credentials and tabs.';
    case 'signoff':
      return 'Confirm this check before signing.';
    default:
      return 'Select an answer from the choices shown.';
  }
}

export function ControlledAnswers({
  fields,
  values,
  blocked,
  change,
  focusRef,
}: {
  fields: ControlledField[];
  values: Responses;
  blocked?: boolean;
  change: (values: Responses) => void;
  focusRef?: Ref<AnswerFocus>;
}) {
  const [step, setStep] = useState<number>();
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const progress = responseProgress(fields, values);
  const ready =
    progress.required -
    progress.missing.length -
    progress.invalid.filter((field) => field.required).length;
  const problem = progress.invalid[0] ?? progress.missing[0];
  const current = blocked ? undefined : step;
  function jump(index?: number, focus = index) {
    setStep(index);
    requestAnimationFrame(() => {
      if (focus !== undefined)
        panel.current
          ?.querySelector<HTMLElement>(
            '[data-position="' + focus + '"] :is(input,textarea,select,button)',
          )
          ?.focus();
    });
  }
  function focusAnswer(field: ControlledField) {
    const index = fields.indexOf(field);
    if (!blocked && index >= 0) jump(current === undefined ? undefined : index, index);
  }
  useImperativeHandle(focusRef, () => ({ focus: focusAnswer }));
  return (
    <div className="cd-stack" ref={panel}>
      {!blocked && (
        <div className="cd-answer-tools">
          <div className="cd-actions">
            <ListChecks size={17} />
            <strong role="status">
              {progress.required
                ? ready +
                  ' of ' +
                  progress.required +
                  ' required ' +
                  (progress.required === 1 ? 'answer' : 'answers') +
                  ' valid'
                : 'All checks optional'}
            </strong>
            {problem && (
              <button type="button" className="cd-link" onClick={() => focusAnswer(problem)}>
                {progress.invalid.length ? 'Fix answer' : 'First missing answer'}
              </button>
            )}
          </div>
          {fields.length > 1 && (
            <button
              type="button"
              className="workspace-button"
              aria-pressed={current !== undefined}
              onClick={() => jump(current === undefined ? 0 : undefined)}
            >
              {current === undefined ? 'One check at a time' : 'Show all checks'}
            </button>
          )}
        </div>
      )}
      {current !== undefined && (
        <div className="cd-heading">
          <button
            className="workspace-button"
            type="button"
            disabled={current === 0}
            onClick={() => jump(current - 1)}
          >
            <ChevronLeft size={15} />
            Previous check
          </button>
          <strong>
            Check {current + 1} of {fields.length}
          </strong>
          <button
            className="workspace-button"
            type="button"
            onClick={() => jump(current + 1 === fields.length ? undefined : current + 1)}
          >
            {current + 1 === fields.length ? 'Review answers' : 'Next check'}
            <ChevronRight size={15} />
          </button>
        </div>
      )}
      {fields.map((field, index) => {
        if (current !== undefined && current !== index) return null;
        const value = Object.hasOwn(values, field.key) ? values[field.key] : '';
        const invalid = progress.invalid.includes(field);
        const exception = progress.exceptions.includes(field);
        const description =
          numeric(field) || field.hint || invalid || exception ? id + '-help-' + index : undefined;
        return (
          <div className="cd-answer" data-position={index} key={field.key}>
            <FieldControl
              field={field}
              value={value}
              description={description}
              invalid={invalid}
              change={(next) => change({ ...values, [field.key]: next })}
            />
            <div className="cd-muted" id={description}>
              {numeric(field) && (
                <p>
                  <strong>{field.unit}</strong> {limits(field)}
                </p>
              )}
              {field.hint && <p>{field.hint}</p>}
              {invalid && <strong className="cd-flag">{invalidHint(field.kind)}</strong>}
              {exception && <strong className="cd-flag">Exception · Add notes</strong>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function TrialForm({
  fields,
  title,
  instructions,
  close,
}: {
  fields: ControlledField[];
  title: string;
  instructions: string;
  close: () => void;
}) {
  const [values, change] = useState<Responses>({});
  const { exceptions } = responseProgress(fields, values);
  return (
    <ControlledDialog title="Try the form" close={close}>
      <h3>{title}</h3>
      <p className="cd-muted">
        These practice answers disappear when you close this preview. They cannot be signed or
        saved.
      </p>
      {instructions && <p className="cd-preserve">{instructions}</p>}
      <ControlledAnswers fields={fields} values={values} change={change} />
      {exceptions.length > 0 && (
        <p className="cd-warning">
          An operator would need notes for {exceptions.map((field) => field.label).join(', ')}.
        </p>
      )}
      <div className="cd-actions">
        <button type="button" className="workspace-button" onClick={() => change({})}>
          Clear answers
        </button>
        <button type="button" className="workspace-primary" onClick={close}>
          Return to review
        </button>
      </div>
    </ControlledDialog>
  );
}
