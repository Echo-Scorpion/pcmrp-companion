import { formatUi } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { LeanLoading, LeanPager } from './LeanShared';
import { lean, type LeanOwner } from './leanClient';
import { useLeanData } from './leanHooks';
import { QuizSuggestions } from './procedureAi/QuizSuggestions';
import { newQuestion, stepQuestions } from './skillsTools';
import type { SkillsItem, SkillsQuestion } from './skillsClient';

type ItemProps = { item: SkillsItem; change: (patch: Partial<SkillsItem>) => void };

export function SkillsProcedurePicker({ owner, item, change }: ItemProps & { owner: LeanOwner }) {
  const t = useUiText();
  const [search, find] = useState('');
  const [offset, page] = useState(0);
  const [show, toggle] = useState(false);
  const [pick, select] = useState('');
  const id = pick || item.procedure_id || '';
  const catalog = useLeanData(owner, lean.procedures, { search, offset }, show && owner.procedures);
  const detail = useLeanData(owner, lean.procedure, { procedure_id: id }, !!id && owner.procedures);
  if (!owner.procedures && !item.procedure_id) return null;
  const current = detail.data?.current;
  const linked =
    !!current &&
    current.procedure_id === item.procedure_id &&
    current.revision === item.procedure_revision;
  const drafts =
    linked && detail.data && item.check === 'quiz' ? stepQuestions(detail.data.content) : [];
  return (
    <div className="lean-stack tight skills-procedure-picker">
      <div className="lean-actions">
        {item.procedure_id && (
          <strong>
            {item.procedure_id} {t('· Revision')} {item.procedure_revision}
          </strong>
        )}
        {owner.procedures && (
          <button
            type="button"
            aria-expanded={show}
            onClick={() => {
              toggle(!show);
              select('');
            }}
          >
            {show
              ? t('Close list')
              : item.procedure_id
                ? t('Change procedure')
                : t('Link a procedure')}
          </button>
        )}
        {item.procedure_id && (
          <button
            type="button"
            onClick={() => {
              change({ procedure_id: null, procedure_revision: null });
              select('');
            }}
          >
            {t('Remove link')}
          </button>
        )}
      </div>
      {item.procedure_id && !owner.procedures && (
        <p className="lean-caution">
          {t('Ask for Procedures access to verify the link before saving.')}
        </p>
      )}
      {show && (
        <div className="lean-stack tight">
          <label>
            {t('Find an approved procedure')}
            <input
              type="search"
              maxLength={96}
              value={search}
              onChange={(e) => {
                find(e.target.value);
                page(0);
              }}
            />
          </label>
          {!catalog.data ? (
            <LeanLoading {...catalog} />
          ) : (
            <>
              <div className="lean-actions">
                {catalog.data.items.map((p) => (
                  <button type="button" key={p.procedure_id} onClick={() => select(p.procedure_id)}>
                    {p.procedure_id} · {p.title}
                  </button>
                ))}
                {!catalog.data.items.length && <p>{t('No procedures match.')}</p>}
              </div>
              <LeanPager offset={offset} next={catalog.data.next_offset} size={30} onPage={page} />
            </>
          )}
        </div>
      )}
      {id &&
        owner.procedures &&
        (!detail.data ? (
          <LeanLoading {...detail} />
        ) : !current ? (
          <p className="lean-caution">
            {t(
              'This procedure has no approved revision. Choose another or finish approval in Procedures.',
            )}
          </p>
        ) : (
          <div className="lean-actions">
            <span>
              {current.title} · {current.procedure_id} {t('· Approved revision')} {current.revision}
            </span>
            {!linked && (
              <button
                type="button"
                onClick={() => {
                  change({
                    procedure_id: current.procedure_id,
                    procedure_revision: current.revision,
                    skill_id: item.skill_id || current.procedure_id,
                    skill: item.skill || current.title,
                    material:
                      item.material ||
                      'Read the approved steps. Practice each step with your trainer.',
                  });
                  select('');
                  toggle(false);
                }}
              >
                {t('Use revision')} {current.revision}
              </button>
            )}
            {drafts.length > 0 && item.questions.length < 10 && (
              <button
                type="button"
                onClick={() => {
                  const existing = item.questions.filter(
                    (q) => q.prompt || q.choices.some(Boolean),
                  );
                  change({ questions: [...existing, ...drafts].slice(0, 10) });
                }}
              >
                {t('Draft questions from steps')}
              </button>
            )}
          </div>
        ))}
      {linked && item.check === 'quiz' && (
        <small>
          {drafts.length
            ? t('Drafts use step names and expected results. Check every choice before saving.')
            : t(
                'Add your own questions. Step drafts need at least two different short step names or results.',
              )}
        </small>
      )}
      {linked && item.check === 'quiz' && owner.procedures && detail.data && (
        <QuizSuggestions owner={owner} detail={detail.data} item={item} change={change} />
      )}
    </div>
  );
}

export function SkillsQuestions({ item, change, group }: ItemProps & { group: string }) {
  const t = useUiText();
  function edit(n: number, value: Partial<SkillsQuestion>) {
    change({
      questions: item.questions.map((question, i) =>
        i === n ? { ...question, ...value } : question,
      ),
    });
  }
  return (
    <div className="lean-stack">
      <p>
        {t(
          'Select the correct choice for each question. The employee must get every answer right.',
        )}
      </p>
      {item.questions.map((question, n) => (
        <fieldset key={n} className="lean-stack tight skills-question">
          <label>
            {t('Question')} {n + 1}
            <textarea
              required
              rows={2}
              maxLength={1200}
              value={question.prompt}
              placeholder={t('Which two faces should the gauge touch?')}
              onChange={(e) => edit(n, { prompt: e.target.value })}
            />
          </label>
          {question.choices.map((choice, i) => (
            <div key={i} className="skills-choice">
              <label className="lean-check">
                <input
                  type="radio"
                  required
                  name={group + '-answer-' + n}
                  checked={question.correct === i}
                  aria-label={formatUi(t('Correct choice {choice} for question {question}'), {
                    choice: i + 1,
                    question: n + 1,
                  })}
                  onChange={() => edit(n, { correct: i })}
                />
                {t('Correct')}
              </label>
              <input
                required
                aria-label={formatUi(t('Choice {choice} for question {question}'), {
                  choice: i + 1,
                  question: n + 1,
                })}
                maxLength={96}
                value={choice}
                placeholder={
                  i === 0 ? t('Inside faces') : i === 1 ? t('Outside faces') : t('Another choice')
                }
                onChange={(e) =>
                  edit(n, {
                    choices: question.choices.map((text, index) =>
                      index === i ? e.target.value : text,
                    ),
                  })
                }
              />
              {question.choices.length > 2 && (
                <button
                  type="button"
                  aria-label={t('Remove choice') + ' ' + (i + 1)}
                  onClick={() => {
                    const answer = question.correct;
                    edit(n, {
                      choices: question.choices.filter((_, index) => index !== i),
                      correct:
                        answer === undefined || answer === i
                          ? undefined
                          : answer - Number(answer > i),
                    });
                  }}
                >
                  {t('Remove')}
                </button>
              )}
            </div>
          ))}
          <div className="lean-actions">
            {question.choices.length < 6 && (
              <button type="button" onClick={() => edit(n, { choices: [...question.choices, ''] })}>
                {t('Add choice')}
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                change({ questions: item.questions.filter((_, index) => index !== n) })
              }
            >
              {t('Remove question')}
            </button>
          </div>
        </fieldset>
      ))}
      <div className="lean-actions">
        {item.questions.length < 10 && (
          <button
            type="button"
            onClick={() => change({ questions: [...item.questions, newQuestion()] })}
          >
            <Plus size={15} />
            {t('Add question')}
          </button>
        )}
      </div>
    </div>
  );
}
