import { formatUi } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { LayoutList, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { ProcedureContent } from '../generated/types.gen';
import { DraftDialog } from './DraftDialog';
import {
  applyLayout,
  headingsFrom,
  layoutProblem,
  layouts,
  layoutStart,
  type StepLayout,
} from './layout';

type Props = {
  draft: ProcedureContent;
  disabled: boolean;
  apply: (content: ProcedureContent, at: number) => void;
};

export function StepLayouts(props: Props) {
  const t = useUiText();
  const [open, show] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        disabled={props.disabled}
        onClick={() => show(true)}
      >
        <LayoutList size={16} aria-hidden />
        {t('Use a layout')}
      </button>
      {open && <ChooseLayout {...props} close={() => show(false)} />}
    </>
  );
}

function ChooseLayout({ draft, disabled, apply, close }: Props & { close: () => void }) {
  const t = useUiText();
  const presets = [
    { label: t('Safety, setup and inspection'), rows: Object.values(layouts) },
    ...(
      [
        ['Safety', layouts.safety],
        ['Setup', layouts.setup],
        ['Inspection', layouts.inspection],
      ] as const
    ).map(([label, item]) => ({ label: t(label), rows: [item] })),
    ...draft.steps.flatMap((step, index) =>
      step.fields?.length
        ? [
            {
              label: t('Headings from step') + ' ' + (index + 1) + ' · ' + step.title,
              rows: [headingsFrom(step)],
            },
          ]
        : [],
    ),
  ];
  const at = layoutStart(draft);
  const [choice, choose] = useState(0);
  const [edits, setEdits] = useState<Record<number, StepLayout[]>>({});
  const rows = edits[choice] ?? presets[choice].rows;
  const problem = layoutProblem(draft, rows, t);
  function update(index: number, row: StepLayout) {
    setEdits({ ...edits, [choice]: rows.map((prior, n) => (n === index ? row : prior)) });
  }
  function add() {
    if (disabled || problem) return;
    const result = applyLayout(draft, rows);
    apply(result.draft, result.at);
    close();
  }
  return (
    <DraftDialog title={t('Step layout')} close={close}>
      <div className="sop-draft-body lean-stack">
        <label>
          {t('Layout')}
          <select value={choice} onChange={(event) => choose(Number(event.target.value))}>
            {presets.map((preset, index) => (
              <option key={index} value={index}>
                {preset.label}
              </option>
            ))}
          </select>
        </label>
        <p>
          {t(
            'Edit the titles and detail headings here. Add the instructions, values and any warnings in the draft.',
          )}
        </p>
        {rows.map((row, index) => (
          <fieldset className="sop-layout-step lean-stack tight" key={index}>
            <legend>
              {t('Step')} {at + index + 1}
            </legend>
            <label>
              {t('Step title')}
              <input
                value={row.title}
                maxLength={96}
                dir="auto"
                onChange={(e) => update(index, { ...row, title: e.target.value })}
              />
            </label>
            <div className="sop-layout-prompts">
              {row.headings.map((heading, n) => (
                <div key={n}>
                  <label>
                    {t('Detail heading')} {n + 1}
                    <input
                      dir="auto"
                      maxLength={96}
                      value={heading}
                      onChange={(e) =>
                        update(index, {
                          ...row,
                          headings: row.headings.map((value, i) =>
                            i === n ? e.target.value : value,
                          ),
                        })
                      }
                    />
                  </label>
                  <button
                    type="button"
                    aria-label={t('Remove heading') + ' ' + (n + 1)}
                    onClick={() =>
                      update(index, { ...row, headings: row.headings.filter((_, i) => i !== n) })
                    }
                  >
                    <Trash2 size={15} aria-hidden />
                  </button>
                </div>
              ))}
            </div>
            {row.headings.length < 4 && (
              <div className="lean-actions">
                <button
                  type="button"
                  className="lean-link"
                  onClick={() => update(index, { ...row, headings: [...row.headings, ''] })}
                >
                  <Plus size={15} aria-hidden />
                  {t('Add heading')}
                </button>
              </div>
            )}
          </fieldset>
        ))}
      </div>
      <footer className="lean-line">
        <span role="status" className={problem ? 'lean-caution' : undefined}>
          {problem ??
            (at < draft.steps.length
              ? formatUi(t('Uses empty step {step}.'), { step: at + 1 })
              : formatUi(t('Adds after step {step}. Existing work stays in place.'), { step: at }))}
        </span>
        <button
          type="button"
          className="lean-primary"
          disabled={disabled || !!problem}
          onClick={add}
        >
          {t('Add')} {rows.length} {rows.length === 1 ? t('step') : t('steps')}
        </button>
      </footer>
    </DraftDialog>
  );
}
