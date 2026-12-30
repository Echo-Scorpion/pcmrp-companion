import { captureSession, PhoneProblem, witnessTicket } from '../capture/requests';
import type { LeanReceipt, SkillsWitnessPhoneView } from '../service/generated/types.gen';
import { leanId, leanLabel } from '../service/leanValues';
import { digest } from '../service/procedureMediaStudio/attachments';
import { inRange } from '../service/procedureMediaStudio/captureBounds';
import type { SkillsSignature } from '../service/skillsClient';

export { witnessTicket };
type Ink = SkillsSignature['ink'];
export type Marks = { trainer: Ink; operator: Ink };

function usable(ink: Ink) {
  return (
    ink.length <= 30 &&
    ink.reduce((count, stroke) => count + stroke.length, 0) <= 2000 &&
    ink.every(
      (stroke) =>
        inRange(stroke.length, 2, 600) &&
        stroke.every(([x, y]) => inRange(x, 0, 400) && inRange(y, 0, 100)),
    ) &&
    ink.some((stroke) => stroke.some(([x, y]) => x !== stroke[0][0] || y !== stroke[0][1]))
  );
}

export function distinctMarks({ trainer, operator }: Marks) {
  return (
    usable(trainer) && usable(operator) && JSON.stringify(trainer) !== JSON.stringify(operator)
  );
}

function date(value: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return (
    value >= '1900-01-01' &&
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function review(view: SkillsWitnessPhoneView, code: string) {
  const { employee, employee_id, trainer, skill, skill_id, level, assessed_on, expires_on } = view;
  if (
    view.code !== code ||
    !['waiting', 'ready'].includes(view.state) ||
    !inRange(view.remaining_seconds, 1, 900) ||
    !inRange(level, 0, 4) ||
    ![employee, trainer, skill].every((name) => typeof name === 'string' && leanLabel(name)) ||
    ![employee_id, skill_id].every((id) => typeof id === 'string' && leanId.test(id)) ||
    !date(assessed_on) ||
    (expires_on !== null && (!date(expires_on) || expires_on < assessed_on))
  )
    throw new PhoneProblem('pair');
  return { employee, employee_id, trainer, skill, skill_id, level, assessed_on, expires_on, code };
}

export async function openWitness(ticket: string, signal: AbortSignal, send: typeof fetch = fetch) {
  if (!witnessTicket('#witness=' + ticket)) throw new PhoneProblem('pair');
  const pairId = 'C' + (await digest(new Blob([ticket]))).slice(0, 24).toUpperCase();
  const { account, post } = await captureSession(signal, send);
  const code = pairId.slice(-4);
  let until = Infinity;
  let state: 'waiting' | 'ready' | 'denied' = 'waiting';
  let pending: { id: string; marks: string } | undefined;
  function check() {
    if (state !== 'waiting' || Date.now() >= until) throw new PhoneProblem('pair');
  }
  async function read(signal: AbortSignal) {
    check();
    const start = Date.now();
    const reply = await post<SkillsWitnessPhoneView>('witness', { ticket }, signal, account);
    const value = review(reply, code);
    until = Math.min(until, start + reply.remaining_seconds * 1000);
    check();
    state = reply.state;
    return value;
  }
  const view = Object.freeze(await read(signal));
  return {
    view,
    get until() {
      return until;
    },
    get ready() {
      return state === 'ready';
    },
    async refresh(signal: AbortSignal) {
      try {
        if (JSON.stringify(await read(signal)) !== JSON.stringify(view))
          throw new PhoneProblem('pair');
      } catch (error) {
        if (error instanceof PhoneProblem && error.locked) state = 'denied';
        throw error;
      }
    },
    async sign(marks: Marks, signal: AbortSignal) {
      check();
      if (!distinctMarks(marks)) throw new PhoneProblem('file');
      const signatures = {
        operator: { name: view.employee, ink: marks.operator },
        trainer: { name: view.trainer, ink: marks.trainer },
      };
      const encoded = JSON.stringify(signatures);
      if (!pending) pending = { id: crypto.randomUUID(), marks: encoded };
      if (pending.marks !== encoded) throw new PhoneProblem('pair');
      try {
        const receipt = await post<LeanReceipt>(
          'sign',
          { ticket, signatures, confirmed: true },
          signal,
          account,
          pending.id,
        );
        if (receipt.outcome !== 'saved' || receipt.reference !== pairId || receipt.revision !== '1')
          throw new PhoneProblem('retry');
        state = 'ready';
      } catch (error) {
        if (error instanceof PhoneProblem && error.locked) state = 'denied';
        throw error;
      }
    },
  };
}

export type WitnessSession = Awaited<ReturnType<typeof openWitness>>;
