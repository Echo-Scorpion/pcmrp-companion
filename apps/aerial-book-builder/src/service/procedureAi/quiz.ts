import type { ModelBlock } from './model';
import { UiFailure } from '../interfaceLanguage/issue';
import type { ProcedureResponse, ProcedureSummary } from '../generated/types.gen';
import { literals } from '../procedureLanguage/translationReview';
import type { SkillsItem } from '../skillsClient';
import {
  englishBlock,
  invalidDraft,
  plainText,
  type DraftQuestion,
  type LocalModel,
  type QuizStep,
} from './model';

type Revision = Pick<ProcedureSummary, 'procedure_id' | 'revision' | 'status'>;
type Approval = Pick<ProcedureResponse, 'content' | 'held' | 'manual' | 'links_changed'> & {
  selected: Revision;
  current: Revision | null;
};
type Item = Pick<SkillsItem, 'check' | 'questions' | 'procedure_id' | 'procedure_revision'>;

function previous(item: Item) {
  return item.questions.filter(
    (q) => q.prompt || q.choices.some(Boolean) || q.correct !== undefined,
  );
}

export function roomForQuestions(item: Item) {
  return 10 - previous(item).length;
}

function source(approval: Approval): QuizStep[] {
  return approval.content.steps.map(({ title, instruction, expected, warning }, index) => ({
    step: index + 1,
    title,
    instruction,
    expected,
    warning: warning ?? '',
  }));
}

function answers(step: QuizStep) {
  return [step.title, step.expected, step.instruction, step.warning].filter((t) =>
    plainText(t, 96),
  );
}

export function quizBlock(item: Item, approval: Approval): ModelBlock {
  if (
    item.check !== 'quiz' ||
    approval.held ||
    approval.links_changed?.length ||
    !item.procedure_id ||
    !item.procedure_revision ||
    approval.content.procedure_id !== item.procedure_id ||
    ![approval.selected, approval.current].every(
      (r) =>
        r?.status === 'approved' &&
        r.procedure_id === item.procedure_id &&
        r.revision === item.procedure_revision,
    )
  )
    return 'Link the current approved procedure and resolve any holds or changed references.';
  if (approval.manual || approval.content.steps.some((s) => s.document_source))
    return 'Automatic questions need native procedure steps. Write questions for document pages by hand.';
  if (!roomForQuestions(item)) return 'Remove a question to make room for a draft.';
  const steps = source(approval);
  if (steps.length < 2 || new Set(steps.flatMap(answers)).size < 3)
    return 'Use a procedure with two or more steps and at least three short source answers.';
  if (JSON.stringify(steps).length > 12_000)
    return 'This procedure is too long for the local model. Write questions by hand.';
  return englishBlock(approval.content.language);
}

// The model authors prompts and chooses distractors. All answers must be verbatim,
// complete source fields. Show the cited step for a human check of the meaning.
function validate(questions: DraftQuestion[], steps: QuizStep[]) {
  if (!Array.isArray(questions) || questions.length !== 5) throw Error(invalidDraft);
  const all = new Set(steps.flatMap(answers));
  const seen = new Set<string>();
  return Array.from(questions, ({ step, prompt, choices, correct }) => {
    const cited = steps[step - 1];
    if (
      !Number.isInteger(step) ||
      !cited ||
      !plainText(prompt, 1200) ||
      !Array.isArray(choices) ||
      choices.length !== 3 ||
      !Number.isInteger(correct) ||
      correct < 0 ||
      correct >= choices.length
    )
      throw Error(invalidDraft);
    const key = prompt.trim().toLowerCase();
    const facts = new Set(
      literals([cited.title, cited.expected, cited.instruction, cited.warning].join(' ')),
    );
    if (seen.has(key) || literals(prompt).some((token) => !facts.has(token)))
      throw Error(invalidDraft);
    seen.add(key);
    const proof = answers(cited);
    const values = new Set<string>();
    for (const [n, choice] of choices.entries()) {
      if (!all.has(choice) || proof.includes(choice) !== (n === correct)) throw Error(invalidDraft);
      values.add(choice.trim().toLowerCase());
    }
    if (values.size !== choices.length) throw Error(invalidDraft);
    return { step, prompt: prompt.trim(), choices: [...choices], correct };
  });
}

export async function generateQuiz(
  model: LocalModel,
  signal: AbortSignal,
  item: Item,
  approval: Approval,
) {
  if (quizBlock(item, approval)) throw Error(invalidDraft);
  const steps = source(approval);
  const result = await model.generate(
    { kind: 'quiz', language: approval.content.language, steps },
    signal,
  );
  if (result.kind !== 'quiz') throw Error(invalidDraft);
  return validate(result.questions, source(approval));
}

export function insertQuiz(
  item: Item,
  approval: Approval,
  fresh: Approval,
  drafts: DraftQuestion[],
  selected: number[],
) {
  if (
    quizBlock(item, approval) ||
    quizBlock(item, fresh) ||
    !selected.length ||
    selected.length > roomForQuestions(item) ||
    new Set(selected).size !== selected.length ||
    approval.content.language !== fresh.content.language ||
    JSON.stringify(source(approval)) !== JSON.stringify(source(fresh))
  )
    throw new UiFailure(
      'The procedure or course changed. Check the link and draft the questions again.',
    );
  const questions = validate(drafts, source(fresh));
  return [
    ...previous(item),
    ...selected.map((n) => {
      if (!Number.isInteger(n) || !questions[n]) throw Error(invalidDraft);
      const { prompt, choices, correct } = questions[n];
      return { prompt, choices, correct };
    }),
  ];
}
