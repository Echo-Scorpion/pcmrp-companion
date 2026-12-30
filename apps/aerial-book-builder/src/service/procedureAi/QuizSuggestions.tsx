import { useUiText } from '../interfaceLanguage';
import { useMemo, useState } from 'react';
import type { ProcedureResponse } from '../generated/types.gen';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanTask } from '../leanHooks';
import { LeanProblem } from '../LeanShared';
import type { SkillsItem } from '../skillsClient';
import { ModelAction } from './ModelAction';
import type { DraftQuestion } from './model';
import { generateQuiz, insertQuiz, quizBlock, roomForQuestions } from './quiz';
import { useModel } from './useModel';
import { OfflineWriting } from './OfflineWriting';

type Props = {
  item: SkillsItem;
  owner: LeanOwner;
  detail: ProcedureResponse;
  change: (patch: Partial<SkillsItem>) => void;
};

export function QuizSuggestions(props: Props) {
  return (
    <OfflineWriting owner={props.owner}>
      <DraftQuiz {...props} />
    </OfflineWriting>
  );
}
function DraftQuiz(props: Props) {
  const t = useUiText();
  const { item, detail, owner } = props;
  const source = useMemo(() => ({ item, detail }), [item, detail]);
  const { action, result } = useModel(
    { kind: 'quiz', language: detail.content.language },
    source,
    owner.procedures && owner.valid()
      ? quizBlock(item, detail)
      : 'Reopen the procedure with current access.',
    (model, signal) => generateQuiz(model, signal, item, detail),
  );
  return result ? (
    <Preview {...props} questions={result} discard={action.reset} />
  ) : (
    <ModelAction
      action={action}
      label={t('Draft five questions with on-device AI')}
      detail={t('Review each question and answer against the linked procedure before adding it.')}
    />
  );
}

function Preview({
  owner,
  detail,
  item,
  change,
  questions,
  discard,
}: Props & { questions: DraftQuestion[]; discard: () => void }) {
  const t = useUiText();
  const [selected, select] = useState<number[]>([]);
  const task = useLeanTask();
  const limit = roomForQuestions(item);
  function add() {
    if (!selected.length || task.busy || !owner.procedures || !owner.valid()) return;
    void task.run(
      async (signal) => {
        const fresh = await lean.procedure(
          owner,
          {
            procedure_id: detail.selected.procedure_id,
            revision: detail.selected.revision,
          },
          signal,
        );
        return insertQuiz(item, detail, fresh, questions, selected);
      },
      (questions) => {
        if (owner.valid()) {
          change({ questions });
          discard();
        }
      },
    );
  }
  return (
    <fieldset className="lean-stack tight" disabled={task.busy}>
      <legend>
        {t('Review model questions ·')} {item.procedure_id} {t('· Revision')}{' '}
        {item.procedure_revision}
      </legend>
      <small>
        {t(
          'Check the meaning and all choices against the cited step. You can edit or remove questions in the course draft.',
        )}
      </small>
      {questions.map((q, index) => {
        const step = detail.content.steps[q.step - 1];
        const checked = selected.includes(index);
        return (
          <section key={index} className="lean-stack tight">
            <label className="lean-check">
              <input
                type="checkbox"
                checked={checked}
                disabled={!checked && selected.length >= limit}
                onChange={() =>
                  select(
                    checked
                      ? selected.filter((n) => n !== index)
                      : [...selected, index].sort((a, b) => a - b),
                  )
                }
              />
              <strong>{q.prompt}</strong>
            </label>
            <ol>
              {q.choices.map((choice, n) => (
                <li key={n}>
                  {choice}
                  {q.correct === n && <b> {t('· Suggested answer')}</b>}
                </li>
              ))}
            </ol>
            <p>
              <b>
                {t('Step')} {q.step} · {step.title}
              </b>{' '}
              · {step.instruction} · {step.expected}
            </p>
            {step.warning && <p className="lean-caution">{step.warning}</p>}
          </section>
        );
      })}
      <div className="lean-actions">
        <button type="button" disabled={!selected.length} onClick={add}>
          {t('Add selected questions to draft')}
        </button>
        <button type="button" onClick={discard}>
          {t('Discard suggestions')}
        </button>
        <small>
          {selected.length} {t('selected · Room for')} {limit}
        </small>
      </div>
      {task.busy && <p role="status">{t('Checking the approved revision…')}</p>}
      <LeanProblem message={task.error} />
    </fieldset>
  );
}
