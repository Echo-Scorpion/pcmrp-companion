import type { ProcedureResponse, SopLink } from '../generated/types.gen';
import { UiFailure } from '../interfaceLanguage/issue';
import type { LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { LeanQr } from '../LeanShared';
import { feedbackCode } from './code';
import { acceptsFeedback } from './policy';
import { verifyFeedbackCode } from './paper';

async function verify(
  owner: LeanOwner,
  { source, grid }: { source: SopLink; grid: string[] },
  signal: AbortSignal,
) {
  await verifyFeedbackCode(source, grid);
  signal.throwIfAborted();
  if (!owner.procedures || !owner.valid())
    throw new UiFailure('Reopen Procedures to check your access.');
  return grid;
}

export function FeedbackCode({
  owner,
  detail,
  label,
}: {
  owner: LeanOwner;
  detail: ProcedureResponse;
  label: string;
}) {
  const { procedure_id, revision } = detail.selected;
  const source = { procedure_id, revision };
  const grid = detail.feedback_grid;
  const show =
    acceptsFeedback(detail) &&
    detail.reader_print !== false &&
    detail.selected.status === 'approved' &&
    !!grid;
  const checked = useLeanData(owner, verify, { source, grid: grid ?? [] }, show);
  if (!checked.data) return null;
  return (
    <div className="lean-line" style={{ overflowWrap: 'anywhere' }}>
      <LeanQr label={feedbackCode(source)} grid={checked.data} />
      <div>
        <strong>{label}</strong>
        <br />
        <code dir="ltr">{feedbackCode(source)}</code>
      </div>
    </div>
  );
}
