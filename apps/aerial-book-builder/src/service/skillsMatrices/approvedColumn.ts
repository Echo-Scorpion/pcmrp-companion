import { UiFailure } from '../interfaceLanguage/issue';
import { lean, type LeanOwner } from '../leanClient';

export async function approvedColumn(owner: LeanOwner, id: string, signal: AbortSignal) {
  const unavailable = 'Check the latest approval in Procedures and refresh this matrix.';
  if (!owner.supervise || !owner.procedures || !owner.valid()) throw new UiFailure(unavailable);
  const { current } = await lean.procedure(owner, { procedure_id: id }, signal);
  if (
    !current ||
    current.procedure_id !== id ||
    current.status !== 'approved' ||
    !/^[1-9]\d*$/.test(current.revision)
  )
    throw new UiFailure(unavailable);
  return { procedureId: id, revision: current.revision };
}
