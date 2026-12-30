import { BookOpen } from 'lucide-react';
import { useUiText } from '../interfaceLanguage';
import { approvedColumn } from './approvedColumn';
import type { LeanOwner } from '../leanClient';
import { useLeanTask, type ProcedureLink } from '../leanHooks';
import { LeanProblem } from '../LeanShared';

export type OpenProcedure = (link: ProcedureLink) => void;

export function ProcedureHeading({
  owner,
  label,
  id,
  open,
}: {
  owner?: LeanOwner;
  label: string;
  id?: string | null;
  open?: OpenProcedure;
}) {
  const t = useUiText();
  const task = useLeanTask();
  if (!owner?.supervise || !owner.procedures || !id || !open) return <>{label}</>;
  return (
    <>
      <button
        type="button"
        className="lean-link"
        disabled={task.busy}
        aria-label={t('Open current procedure') + ' · ' + label + ' · ' + id}
        onClick={() => void task.run((signal) => approvedColumn(owner, id, signal), open)}
      >
        <BookOpen size={16} aria-hidden /> {label}
      </button>
      {task.error && <LeanProblem message={task.error} />}
    </>
  );
}
