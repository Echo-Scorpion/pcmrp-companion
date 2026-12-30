import type { ProcedureResponse } from '../generated/types.gen';
import type { UiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { matchesDraft } from '../bulkReceipts';
import type { BatchResult, Reply, Save } from '../procedureLibrary/batch';
import { copyDraft, copyScope } from './copy';
import { declinedCopy, type CopyRow } from './groupCopy';

export async function submitCopy(
  { row, target, review }: CopyRow,
  reason: string,
  read: () => Promise<ProcedureResponse>,
  save: Save,
  report: (result: BatchResult) => void,
  signal: AbortSignal,
  t: UiText = (key) => key,
) {
  if (!review) return;
  const id = row.procedure_id;
  const reject = (message: string) => report({ id, target: target.id, submitted: false, message });
  signal.throwIfAborted();
  let detail: ProcedureResponse;
  try {
    detail = await read();
  } catch (error) {
    signal.throwIfAborted();
    return reject(declinedCopy(error, t));
  }
  signal.throwIfAborted();
  const { content } = detail;
  if (
    !copyScope(detail, target) ||
    detail.held !== false ||
    detail.links_changed?.length ||
    detail.selected.revision !== row.revision ||
    content.procedure_id !== id ||
    content.title !== row.title ||
    content.folder !== row.folder ||
    (content.signoffs ?? 1) !== row.signoffs ||
    JSON.stringify(content.tags ?? []) !== JSON.stringify(row.tags ?? [])
  )
    return reject(
      t('The approved revision or site access changed. Reopen the procedure and check both sites.'),
    );

  // One detail read immediately before the save. The service recomputes the
  // signed preview under the write lock so an extra roster query adds no safety.
  const draft = copyDraft(detail, target, review.digest, review, reason);
  const confirm = (receipt: Reply) => {
    if (!matchesDraft(receipt, { content: { procedure_id: target.id }, expected_revision: '0' }))
      throw new UiFailure(
        'The new draft receipt did not match. Check the destination before continuing.',
      );
    report({
      id,
      target: target.id,
      submitted: true,
      revision: receipt.revision,
      message: t('Sent for review'),
    });
  };
  let reply: Reply;
  try {
    reply = await save(draft, confirm);
  } catch (error) {
    signal.throwIfAborted();
    return reject(declinedCopy(error, t));
  }
  confirm(reply);
}
