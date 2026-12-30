// Simulate only the authenticated phone inbox. Keep the actual review dialog,
// local model, row validation, target binding and import path.
import { lean } from '../../src/service/leanClient';
import { PhoneCapture } from '../../src/service/procedurePhone/PhoneCapture';
import { newProcedure } from '../../src/service/procedureWork';

export function pairedReview(owner, apply) {
  const draft = { ...newProcedure({}), procedure_id: 'EXAMPLE-1' };
  const source = { binding: 'test-only', revision: '0', status: null };
  const original = [
    { title: 'Read label', words: 'Um, chekc teh blue lable on TB-30.' },
    { title: 'Stop', words: 'Never remove the guard.' },
  ];
  const inbox = (window.inbox = { operations: [], requests: [], original });
  const ticket_sha256 = 'a'.repeat(64);
  const pair_id = 'C' + 'A'.repeat(24);
  lean.sopCapture = async (_, body, signal) => {
    signal.throwIfAborted();
    inbox.requests.push(body);
    if (!body.pair_id)
      return { state: 'offer', ticket_sha256, pair_id, qr: Array(21).fill('0'.repeat(21)) };
    if (body.pair_id !== pair_id || body.scope.edit_revision) throw Error('Unexpected transfer');
    inbox.operations.push('verify');
    return {
      state: 'ready',
      pair_id,
      expires_at: '2027-01-01T12:00:00Z',
      remaining_seconds: 800,
      rows: structuredClone(original),
    };
  };
  lean.sopPair = async (_, body, signal) => {
    signal.throwIfAborted();
    if (body.pair_id !== pair_id) throw Error('Unexpected pairing command');
    inbox.requests.push(body);
    inbox.operations.push(body.action);
  };
  return (
    <PhoneCapture
      owner={owner}
      disabled={false}
      source={source}
      draft={draft}
      stepAt={0}
      apply={(plan) => apply(plan.content, plan.at, plan.items)}
    />
  );
}
