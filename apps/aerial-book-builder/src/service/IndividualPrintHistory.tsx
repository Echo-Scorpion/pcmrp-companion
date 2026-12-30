import { useState } from 'react';
import type { ServiceContext } from './generated/types.gen';
import type { ReportSelection } from './reportFiles';
import { selectionKey } from './reportPrintProtocol';
import { savedPrintRoots } from './individualPrintJournal';
import IndividualPrinting from './IndividualPrinting';

const button =
  'rounded border border-surface-3 px-3 py-1.5 text-sm text-lift hover:bg-surface-2 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent';
/** Inactive print history never recreates a live assembly or generation entry. */
export default function IndividualPrintHistory({
  context,
  online,
}: {
  context: ServiceContext;
  online: boolean;
}) {
  const [roots, setRoots] = useState<ReportSelection[]>([]);
  const [selected, setSelected] = useState<ReportSelection | null>(null);
  const [message, setMessage] = useState('');
  const check = () => {
    try {
      const saved = savedPrintRoots(context.instance_id, context, window.localStorage);
      setRoots(saved);
      setMessage(
        saved.length
          ? 'Select a retained PDF to read its print history or recover a saved intent.'
          : 'No saved print groups or unconfirmed print intents on this profile.',
      );
    } catch {
      setMessage('Saved print history could not be verified. Existing records are preserved.');
    }
  };
  return (
    <section
      aria-label="Independent Work Order print history"
      className="space-y-3 border-t border-surface-3 pt-4"
    >
      <h2 className="font-heading text-lg font-semibold">Print history and recovery</h2>
      <p className="text-sm text-steel">
        Print groups remain available here after their generation entry is forgotten. Reading
        history never prints or restores an active Work Order.
      </p>
      <button className={button} disabled={!online} onClick={check}>
        Check saved print history
      </button>
      {message && (
        <p role="status" className="text-sm text-steel">
          {message}
        </p>
      )}
      {roots.map((root) => (
        <button
          key={selectionKey(root)}
          className={`${button} block max-w-full break-all text-left`}
          disabled={!online}
          onClick={() => setSelected(root)}
        >
          Review print history · PDF {root.job_id.slice(-8)} · {root.artifact.page_count} pages
        </button>
      ))}
      {selected && (
        <IndividualPrinting key={selectionKey(selected)} selection={selected} online={online} />
      )}
    </section>
  );
}
