import { AlertTriangle } from 'lucide-react';
import type { PreflightResult } from '../types';

const reasonLabels: Record<string, string> = {
  root_unavailable: 'Drawing folder is unavailable',
  no_association: 'No matching drawing',
  custom_file_missing: 'Selected custom drawing is missing',
  file_missing: 'Drawing file is missing',
  unreadable_file: 'Drawing PDF cannot be read',
};

export function PreflightWarning({
  result,
  onProceed,
  onCancel,
  actionLabel,
}: {
  result: PreflightResult;
  onProceed: () => void;
  onCancel: () => void;
  actionLabel: string;
}) {
  const problems = result.drawing_problems?.length
    ? result.drawing_problems
    : result.missing_drawings.map((part_number) => ({
        part_number,
        reason: 'no_association',
        filename: '',
      }));
  const sourceWarning = result.source?.is_stale || result.source?.offline;
  return (
    <div role="alert" className="shrink-0 border-b border-warning/30 bg-warning/5 px-6 py-3">
      <div className="flex flex-wrap items-start gap-3">
        <AlertTriangle size={20} className="text-warning shrink-0 mt-0.5" />
        <div className="flex-1 min-w-48">
          <p className="text-sm font-semibold text-warning mb-1">
            {sourceWarning ? 'Review source data before continuing' : 'Drawings need attention'}
          </p>
          {result.source && (
            <p className="text-sm text-steel mb-1">
              Data last loaded:{' '}
              {result.source.last_load
                ? new Date(result.source.last_load).toLocaleString()
                : 'Unknown'}
              .{result.source.is_stale ? ' This data is out of date.' : ''}
              {result.source.offline ? ' The source is offline.' : ''}
            </p>
          )}
          {problems.length > 0 && (
            <p className="text-sm text-steel mb-1">
              These drawings will be left out if you continue.
            </p>
          )}
          <ul className="max-h-32 overflow-y-auto text-sm text-steel space-y-1">
            {problems.map((problem) => (
              <li key={`${problem.part_number}:${problem.filename}:${problem.reason}`}>
                <span className="text-off">
                  {problem.part_number}
                  {problem.filename ? ` — ${problem.filename}` : ''}
                </span>
                {`: ${reasonLabels[problem.reason] ?? 'Drawing is unavailable'}`}
              </li>
            ))}
          </ul>
          {result.preparation_id && (
            <p className="text-sm text-steel mt-1">
              Continue uses this reviewed document. To include newer data or drawings, cancel and
              start again.
            </p>
          )}
        </div>
        <div className="flex gap-2 shrink-0">
          <button
            onClick={onCancel}
            className="px-3 py-1.5 text-xs text-steel hover:text-lift bg-surface-3 rounded cursor-pointer transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={onProceed}
            className="px-3 py-1.5 text-xs text-surface-0 bg-warning hover:bg-warning/90 rounded cursor-pointer font-medium transition-colors"
          >
            {actionLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
