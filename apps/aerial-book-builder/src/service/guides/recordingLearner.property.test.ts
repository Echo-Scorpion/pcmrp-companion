import { expect, it } from 'vitest';
import { example, learnerCase, sid, today } from '../../../tests/e2e/guideLearnerFixture';
import type { SkillCoverage } from '../generated/types.gen';
import type { SkillsAssignment, SkillsDetail } from '../skillsClient';
import { courseProgress, expiring, pending, taskStatus, trainingCode } from '../skillsTools';

function assignment() {
  const practice = learnerCase();
  const code = trainingCode(example.code);
  const request = (path: string, fields: object, id?: string) => practice.handle(
    '/lean/skills-' + path,
    JSON.stringify({ expected_context: {instance_id:'practice',actor_sid:sid}, code, ...fields }),
    id,
  );
  const read = () => request('assignment',{review:false}).data as SkillsDetail;
  let id = 0;
  const submit = (skill_id: string, answers: number[], version = read().assignment.version) =>
    request('submit', {
      skill_id, answers, expected_version: version, note: null, photo: null, confirmed: true,
      signature:{name:example.name,ink:[]},
    }, 'practice-' + ++id);

  function inspect() {
    const detail = read();
    const mine = request('mine',{}).data as {assignments:SkillsAssignment[];targets:SkillCoverage[]};
    expect(mine.assignments).toEqual([detail.assignment]);
    expect(detail.assignment.version).toBe(String(detail.events.length));
    expect(detail.events.every((event) => !event.signature && !event.recorded_by)).toBe(true);
    const completed = mine.targets.filter(t => t.level === t.target.level && !t.gaps.length);
    const progress = courseProgress(mine.assignments);
    expect(progress).toEqual({assigned:1, items:2, done:completed.length, complete:Number(completed.length === 2)});
    expect(pending(detail.assignment)).toBe(completed.length < 2);
    expect(taskStatus(detail.assignment, today) === 'Complete').toBe(completed.length === 2);
    return {detail, targets:mine.targets};
  }
  return { ...practice, inspect, submit, read };
}

it('keeps the filmed training record and actual Skills progress consistent for all two-question answers in either item order', () => {
  for (const first of ['TRAY','PAIR']) {
    for (const bag of [0,1]) {
      for (const other of [0,1]) {
        const state = assignment();
        const {detail} = state.inspect();
        const quiz = detail.course.sections.flatMap(s => s.items).find(i => i.skill_id === 'PAIR')!;
        const [pick, spare] = quiz.questions;
        expect(quiz.questions.every(q => q.correct === undefined)).toBe(true);
        // Use the printed card and the directions, independently of the grader's index key.
        const digits = pick.prompt.match(/\d{4}/)![0];
        const score = Number(pick.choices[bag].includes(digits)) +
          Number(spare.choices[other].startsWith('Keep it outside'));
        if (first === 'TRAY') {
          expect(state.submit('TRAY', []).status).toBe(200);
          state.inspect();
        }
        expect(state.submit('PAIR', [bag, other]).status).toBe(200);
        const {detail: graded} = state.inspect();
        expect(graded.results.find(r => r.skill_id === 'PAIR')).toMatchObject({
          state:score === 2 ? 'waiting' : 'locked', score, attempts:1, remaining:0,
        });
        expect(taskStatus(graded.assignment, today)).toBe(score === 2 ? 'Trainer check' : 'Needs coaching');
        expect(taskStatus(graded.assignment, '2027-04-10')).toContain('Overdue');
        expect(state.submit('PAIR', [bag,other]).status).toBe(409);
        expect(state.read()).toEqual(graded);
        if (first === 'PAIR') {
          expect(state.submit('TRAY', []).status).toBe(200);
          state.inspect();
        }
        if (score < 2) {
          expect(() => state.approve()).toThrow();
          expect(state.inspect().detail.assignment.done).toBe(1);
          if (score === 0) continue; // This lesson scripts coaching for exactly one missed answer.
          state.coach();
          const coached = state.inspect().detail;
          expect(taskStatus(coached.assignment,today)).toBe('In progress');
          expect(state.submit('PAIR',[1,0],graded.assignment.version).status).toBe(409);
          expect(state.read()).toEqual(coached);
          expect(state.submit('PAIR',[1,0]).status).toBe(200);
          expect(state.inspect().detail.assignment).toMatchObject({done:1, waiting:1, locked:0});
        }
        state.approve();
        const saved = state.inspect();
        expect(saved.detail.assignment.done).toBe(2);
        expect(saved.detail.events.filter(e => e.score !== null).map(e => e.score))
          .toEqual(score === 2 ? [2] : [2, score]);
        const approved = saved.targets.find(t => t.target.skill_id === 'PAIR')!;
        expect(expiring(approved, today, 29)).toBe(false);
        expect(expiring(approved, today, 30)).toBe(true);
        expect(state.submit('PAIR',[1,0]).status).toBe(409);
        expect(state.read()).toEqual(saved.detail);
      }
    }
  }
});
