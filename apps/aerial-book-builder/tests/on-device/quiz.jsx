// An approved procedure invented for a local model rehearsal. Only the final
// revision read is simulated. The editor and the on-device model are real.
import { QuizSuggestions } from '../../src/service/procedureAi/QuizSuggestions';
import { lean } from '../../src/service/leanClient';

const item = { procedure_id: 'DEMO-LABEL', procedure_revision: '3', check: 'quiz', questions: [] };
const selected = {
  procedure_id: item.procedure_id,
  revision: item.procedure_revision,
  status: 'approved',
};
const steps = [
  ['Open the practice folder', 'Select the blue folder.', 'A drawing list appears.'],
  ['Find the job sheet', 'Open the assembly drawing.', 'The bracket is visible.'],
  ['Check the contents', 'Count 12 washers.', 'The count matches the drawing.'],
  ['Prepare the label', 'Write TB-30 on the green sticker.', 'The sticker shows the part code.'],
  ['File the drawing', 'Close the drawing window.', 'The job list returns.'],
].map(([title, instruction, expected]) => ({ title, instruction, expected, warning: '' }));
const detail = {
  content: { procedure_id: item.procedure_id, language: 'en', steps },
  selected,
  current: selected,
  held: false,
};

export function questionEditor(owner, apply) {
  window.rechecks = 0;
  window.facts = steps;
  lean.procedure = async (author, source, signal) => {
    if (
      author !== owner ||
      source.procedure_id !== item.procedure_id ||
      source.revision !== '3' ||
      signal.aborted
    )
      throw Error('Invalid training context');
    window.rechecks++;
    if (window.newer) return { ...detail, current: { ...selected, revision: '4' } };
    return structuredClone(detail);
  };
  return <QuizSuggestions item={item} owner={owner} detail={detail} change={apply} />;
}
