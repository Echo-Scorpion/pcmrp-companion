import { expect, it, vi } from 'vitest';
import { newProcedure } from '../procedureWork';
import { newQuestion } from '../skillsTools';
import { generateQuiz, quizBlock, insertQuiz } from './quiz';
import type { DraftQuestion, LocalModel } from './model';

function example() {
  const content = newProcedure({});
  content.procedure_id = 'CLIP';
  content.steps = ['Blue', 'Red', 'Orange', 'Grey', 'Green'].map((colour) => ({
    title: 'Fit ' + colour,
    instruction: 'Place the matching clip.',
    expected: colour + ' visible',
  }));
  const reference = { status: 'approved' as const, procedure_id: 'CLIP', revision: '7' };
  const approved = { content, selected: reference, current: reference, held: false };
  const item = {
    check: 'quiz' as const,
    procedure_id: 'CLIP',
    procedure_revision: '7',
    questions: [newQuestion()],
  };
  const questions: DraftQuestion[] = content.steps.map((s, index) => ({
    step: index + 1,
    prompt: 'What is visible after ' + s.title + '?',
    choices: [
      s.expected,
      content.steps[(index + 1) % 5].expected,
      content.steps[(index + 2) % 5].expected,
    ],
    correct: 0,
  }));
  const model: LocalModel = {
    availability: async () => 'available',
    generate: vi.fn(async () => ({ kind: 'quiz' as const, questions })),
  };
  return { approved, item, model, questions };
}

const signal = new AbortController().signal;
it('validates five model questions, keeps existing edits and drops evidence metadata on insertion', async () => {
  const { approved, item, model, questions } = example();
  const saved = { prompt: 'In progress', choices: ['', ''] };
  item.questions.push(saved);
  const drafts = await generateQuiz(model, signal, item, approved);
  expect(drafts).toEqual(questions);
  expect(model.generate).toHaveBeenCalledWith(
    { kind: 'quiz', language: 'en', steps: expect.any(Array) },
    signal,
  );
  const result = insertQuiz(item, approved, approved, drafts, [0, 2]);
  expect(result).toEqual([
    saved,
    ...[0, 2].map((n) => ({
      prompt: questions[n].prompt,
      choices: questions[n].choices,
      correct: 0,
    })),
  ]);
  expect(item.questions).toHaveLength(2);
  expect(() => insertQuiz(item, approved, { ...approved, held: true }, drafts, [0])).toThrow();
  expect(() => insertQuiz(item, approved, { ...approved, current: null }, drafts, [0])).toThrow();
  expect(() =>
    insertQuiz(
      item,
      approved,
      { ...approved, content: { ...approved.content, steps: approved.content.steps.slice(1) } },
      drafts,
      [0],
    ),
  ).toThrow();
  expect(() => insertQuiz(item, approved, approved, drafts, [0, 0])).toThrow();
  expect(() =>
    insertQuiz({ ...item, questions: Array(9).fill(saved) }, approved, approved, drafts, [0, 1]),
  ).toThrow();
});

it('blocks missing, held, mismatched, obsolete, external and non-quiz references', async () => {
  const { approved, item, model } = example();
  expect(quizBlock(item, { ...approved, current: null })).toBeTruthy();
  expect(
    quizBlock(item, { ...approved, selected: { ...approved.selected, revision: '6' } }),
  ).toBeTruthy();
  expect(
    quizBlock(item, { ...approved, current: { ...approved.current, revision: '8' } }),
  ).toBeTruthy();
  expect(quizBlock({ ...item, check: 'trainer' }, approved)).toBeTruthy();
  await expect(generateQuiz(model, signal, item, { ...approved, held: true })).rejects.toThrow();
  approved.content.steps[0].document_source = {
    code: 'DOC',
    revision: '3',
    page: 1,
    sha256: 'a'.repeat(64),
  };
  expect(quizBlock(item, approved)).toMatch(/native/i);
  expect(model.generate).not.toHaveBeenCalled();
});

it.each([
  'short',
  'invalid step',
  'bad index',
  'duplicate prompt',
  'duplicate choice',
  'uncited answer',
  'invented choice',
  'new limit',
  'hidden',
])('rejects the whole quiz before review for %s', async (problem) => {
  const { approved, item, questions, model } = example();
  const q = questions[0];
  if (problem === 'short') questions.pop();
  if (problem === 'invalid step') q.step = 0;
  if (problem === 'bad index') q.correct = 3;
  if (problem === 'duplicate prompt') q.prompt = questions[1].prompt;
  if (problem === 'duplicate choice') q.choices[2] = q.choices[0];
  if (problem === 'uncited answer') q.correct = 1;
  if (problem === 'invented choice') q.choices[2] = 'Purple visible';
  if (problem === 'new limit') q.prompt = 'Which colour at 30 mm?';
  if (problem === 'hidden') q.prompt += '\u202e';
  await expect(generateQuiz(model, signal, item, approved)).rejects.toThrow();
});
