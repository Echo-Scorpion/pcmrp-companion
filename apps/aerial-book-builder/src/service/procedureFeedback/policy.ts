import { UiFailure } from '../interfaceLanguage/issue';
import { counter } from '../../lib/remoteProtocol';
import type {
  LeanReceipt,
  ProcedureResponse,
  SopFeedbackChange,
  SopFeedbackPolicy,
} from '../generated/types.gen';
import { leanId } from '../leanValues';

export type Scope = SopFeedbackChange['scope'];
export type Change = Omit<SopFeedbackChange, 'expected_context'>;
const changed =
  'The feedback settings or procedure list changed. Refresh and check your selection again.';

export function acceptsFeedback(detail: Pick<ProcedureResponse, 'feedback_enabled'>) {
  // Older services accept signed feedback and omit this field.
  return detail.feedback_enabled === undefined || detail.feedback_enabled === true;
}

export function feedbackOff(language: string) {
  switch (language.split('-')[0]) {
    case 'es':
      return 'Los comentarios están desactivados para este procedimiento. Puede consultar sus comentarios anteriores.';
    case 'fr':
      return 'Les commentaires sont désactivés pour cette procédure. Vos commentaires précédents restent disponibles.';
    default:
      return 'Feedback is off for this procedure. You can still check your previous feedback.';
  }
}

export function checkedPolicy(policy: SopFeedbackPolicy, procedureId?: string) {
  const { procedure_id, enabled, existing_total, existing_enabled } = policy;
  if (
    !counter(policy.revision, true) ||
    typeof policy.future_enabled !== 'boolean' ||
    !Number.isSafeInteger(existing_total) ||
    !Number.isSafeInteger(existing_enabled) ||
    existing_enabled < 0 ||
    existing_enabled > existing_total ||
    procedure_id !== (procedureId ?? null) ||
    (procedureId
      ? !leanId.test(procedureId) ||
        typeof enabled !== 'boolean' ||
        (enabled ? !existing_enabled : existing_enabled === existing_total)
      : enabled !== null)
  )
    throw Error(changed);
  return policy;
}

export function changeRequest(
  policy: SopFeedbackPolicy,
  scope: Scope,
  enabled: boolean,
  reason: string,
): Change {
  const key = policy.procedure_id;
  checkedPolicy(policy, key ?? undefined);
  if (
    (scope === 'procedure') !== !!key ||
    !['procedure', 'future', 'existing', 'all'].includes(scope) ||
    typeof enabled !== 'boolean'
  )
    throw new UiFailure('Choose the procedures to update.');
  const note = reason.trim();
  if (!note || note.length > 1200 || /\p{Cc}/u.test(note.replace(/[\r\n]/g, '')))
    throw new UiFailure('Enter a reason of up to 1,200 characters.');
  return {
    expected_revision: policy.revision,
    scope,
    enabled,
    note,
    ...(key ? { procedure_id: key } : {}),
    ...(scope === 'existing' || scope === 'all' ? { expected_total: policy.existing_total } : {}),
  };
}

type Api = {
  valid: () => boolean;
  read: () => Promise<SopFeedbackPolicy>;
  save: (body: Change) => Promise<Pick<LeanReceipt, 'outcome' | 'reference' | 'revision'>>;
};

export async function savePolicy(
  preview: SopFeedbackPolicy,
  change: Change,
  api: Api,
  signal: AbortSignal,
) {
  function live() {
    signal.throwIfAborted();
    if (!api.valid()) throw new UiFailure('Reopen Procedures to check your supervisor access.');
  }
  live();
  const current = checkedPolicy(await api.read(), preview.procedure_id ?? undefined);
  live();
  const checked = changeRequest(current, change.scope, change.enabled, change.note);
  if (
    current.revision !== preview.revision ||
    current.enabled !== preview.enabled ||
    current.future_enabled !== preview.future_enabled ||
    ((change.scope === 'existing' || change.scope === 'all') &&
      current.existing_enabled !== preview.existing_enabled) ||
    change.expected_revision !== checked.expected_revision ||
    change.expected_total !== checked.expected_total ||
    change.procedure_id !== checked.procedure_id
  )
    throw Error(changed);
  const receipt = await api.save(checked);
  live();
  if (
    receipt.outcome !== 'sop_configured' ||
    receipt.reference !== (change.procedure_id ?? 'Feedback') ||
    receipt.revision !== (BigInt(change.expected_revision) + 1n).toString()
  )
    throw new UiFailure('Check the saved feedback settings before trying again.');
  return receipt;
}
