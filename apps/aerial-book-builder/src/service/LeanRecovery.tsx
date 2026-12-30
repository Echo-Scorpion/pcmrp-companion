import { useUiText } from './interfaceLanguage';
import { useContext } from 'react';
import type {
  BoardChange,
  ConfirmLabels,
  ProcedureRecord,
  ProcedureReview,
  RecordAssessment,
  RefillCommand,
  ResolveRecord,
  SaveCards,
  SaveProcedure,
  SaveSkillTarget,
  SopAssign,
  SopDecision,
  SopIssue,
  SopSetArchived,
  SopPlacement,
  SopRequest,
  SopStart,
  SopUpload,
} from './generated/types.gen';
import type { KanbanDecision } from './kanbanClient';
import type { LeanOwner } from './leanClient';
import { receiptLabels, type Recovery } from './leanCommands';
import { draftKey, LeanDraftContext } from './leanDrafts';
import { useLeanTask } from './leanHooks';
import { operationText } from './procedureWork';
import { SubmittedTask } from './tasks/TaskRecovery';
import { showAssignedTask } from './tasks/taskDrafts';
import { KanbanBatchReceipt } from './KanbanBatchReceipt';
import { groupSlot } from './procedureLibrary/groupProgress';

function SubmittedWork({ command }: Pick<Recovery, 'command'>) {
  const t = useUiText();
  const { body, kind } = command;
  switch (kind) {
    case 'sop-post':
      return <h3>{t('Update the visitor links for an approved guide')}</h3>;
    case 'sop-set-feedback':
      return <h3>{t('Procedure feedback settings')}</h3>;
    case 'skills-pair':
      return (
        <h3>
          {t('Sign on a phone or tablet')} · {JSON.parse(body).pair_id.slice(-4)}
        </h3>
      );
    case 'sop-pair':
      return (
        <h3>
          {t('Phone capture')} · {JSON.parse(body).pair_id}
        </h3>
      );
    case 'sop-set-brand':
      return <h3>{t('Company mark for new procedures')}</h3>;
    case 'sop-set-archived': {
      const item: SopSetArchived = JSON.parse(body);
      return (
        <div>
          <h3>
            {item.archived ? t('Confirm archive') : t('Confirm restore')} · {item.procedure_id}{' '}
            {t('· Rev')} {item.revision}
          </h3>
          <p>{item.reason}</p>
        </div>
      );
    }
    case 'sop-set-site-team':
      return <h3>{t('Manage site team')}</h3>;
    case 'sop-set-access':
      return <h3>{t('Reading access for procedures')}</h3>;
    case 'sop-organize':
      return <h3>{t('Arrange library')}</h3>;
    case 'sop-issue': {
      const item: SopIssue = JSON.parse(body);
      return (
        <h3>
          {t('Issue')} {item.procedure_id} {t('· Rev')} {item.revision} · {item.location} ·{' '}
          {item.copy_id}
        </h3>
      );
    }
    case 'sop-placement': {
      const item: SopPlacement = JSON.parse(body);
      return (
        <h3>
          {item.action === 'placed' ? t('Place') : t('Withdraw')} {item.procedure_id} {t('· Rev')}{' '}
          {item.revision} · {item.copy_id}
        </h3>
      );
    }
    case 'sop-upload': {
      const upload: SopUpload = JSON.parse(body);
      return (
        <p>
          {t('File piece')} {upload.part + 1} · {t(upload.purpose)}
          {t('. Continue and save again to finish attaching the file.')}
        </p>
      );
    }
    case 'sop-start': {
      const start: SopStart = JSON.parse(body);
      return (
        <h3>
          {t('Start timer ·')} {start.procedure_id} · {start.job} · {start.operation}
        </h3>
      );
    }
    case 'sop-request': {
      const request: SopRequest = JSON.parse(body);
      return (
        <h3>
          {t('Request instructions ·')} {request.title} · {request.station}
        </h3>
      );
    }
    case 'sop-decide': {
      const decision: SopDecision = JSON.parse(body);
      return (
        <h3>
          {t('Respond to request ·')} {decision.request_id} · {t(decision.decision)}
        </h3>
      );
    }
    case 'sop-assign': {
      const assignment: SopAssign = JSON.parse(body);
      return (
        <h3>
          {t('Assign review ·')} {assignment.procedure_id} · {assignment.record_id}
        </h3>
      );
    }
    case 'record-procedure': {
      const record: ProcedureRecord & { operation_id?: number | null } = JSON.parse(body);
      const action = { run: t('Checks'), feedback: t('Feedback'), read: t('Reading') }[
        record.action
      ];
      return (
        <>
          <h3>
            {action} · {record.procedure_id} {t('· Revision')} {record.revision} · {record.language}
          </h3>
          <p>
            {t('Current revision at submission was')} {record.expected_current}.
          </p>
          {record.job && (
            <p>
              {t('Job')} {record.job} · {operationText(record.operation, record.operation_id)}
              {record.serial && ' · ' + t('Serial') + ' ' + record.serial}
            </p>
          )}
          {record.answers?.map((answer) => (
            <p key={answer.step}>
              {t('Step')} {answer.step} · {answer.value}
            </p>
          ))}
          {record.note && (
            <p>
              {record.step && t('Step') + ' ' + record.step + ' · '}
              {record.note}
            </p>
          )}
        </>
      );
    }
    case 'task-set-alerts':
      return <h3>{t('Private alerts')}</h3>;
    case 'task-assign':
    case 'task-change':
    case 'task-start':
    case 'task-submit':
      return <SubmittedTask command={command} />;
    case 'refill': {
      const change: RefillCommand = JSON.parse(body);
      return (
        <h3>
          {t('Refill ·')} {change.card_id} {t('· Version')} {change.version} ·{' '}
          {change.action === 'refill' && change.placed_quantity && change.stock_unit
            ? change.placed_quantity + ' ' + change.stock_unit
            : change.action === 'update_supply'
              ? t('update supply')
              : t(change.action)}
        </h3>
      );
    }
    case 'save-cards': {
      const { rows }: SaveCards = JSON.parse(body);
      return (
        <h3>
          {t('Save cards ·')} {rows.map(({ card }) => card.card_id).join(', ')}
        </h3>
      );
    }
    case 'confirm-labels': {
      const { cards, action }: ConfirmLabels & { action?: string } = JSON.parse(body);
      return (
        <h3>
          {t('Labels ·')} {t(action ?? 'place')} ·{' '}
          {cards.map(({ key, version }) => key + '/' + version).join(', ')}
        </h3>
      );
    }
    case 'kanban-bulk': {
      const { cards, note }: ConfirmLabels & { note: string } = JSON.parse(body);
      return (
        <h3>
          {t('Change')} {cards.length} {t('Kanban cards ·')} {note}
        </h3>
      );
    }
    case 'kanban-review': {
      const { submission, decision }: { submission: string; decision: KanbanDecision } =
        JSON.parse(body);
      return (
        <h3>
          {t('Kanban review')} {submission} · {t(decision)}
        </h3>
      );
    }
    case 'kanban-settings':
      return <h3>{t('Change Kanban settings')}</h3>;
    case 'save-procedure': {
      const { content }: SaveProcedure = JSON.parse(body);
      return (
        <h3>
          {t('Save draft ·')} {content.procedure_id} · {content.title}
        </h3>
      );
    }
    case 'review-procedure': {
      const review: ProcedureReview = JSON.parse(body);
      return (
        <h3>
          {t('Review ·')} {review.procedure_id} {t('· Revision')} {review.revision} ·{' '}
          {t(review.decision)}
        </h3>
      );
    }
    case 'resolve-record': {
      const record: ResolveRecord = JSON.parse(body);
      return (
        <h3>
          {t('Resolve ·')} {record.procedure_id} {t('· Revision')} {record.revision} ·{' '}
          {record.record_id}
        </h3>
      );
    }
    case 'skills-people':
    case 'skills-course':
    case 'skills-assign':
    case 'skills-submit':
    case 'skills-goal':
    case 'skills-check': {
      const entry = JSON.parse(body);
      if (kind === 'skills-assign' && entry.replacement) {
        return (
          <h3>
            {t('Reassign')} {entry.course_id} {t('· Revision')} {entry.revision} ·{' '}
            {entry.employees.length} {entry.employees.length === 1 ? t('learner') : t('learners')}
          </h3>
        );
      }
      const label = {
        'skills-people': t('Save training records'),
        'skills-course': t('Save course'),
        'skills-assign': entry.targets_only ? t('Set targets') : t('Assign course'),
        'skills-submit': t('Submit training item'),
        'skills-check': t('Record trainer decision'),
        'skills-goal': t('Set minimum staffing'),
      }[kind];
      return (
        <h3>
          {label} ·{' '}
          {entry.course?.course_id ??
            entry.course_id ??
            entry.code ??
            entry.people?.length ??
            entry.station + ' / ' + entry.shift}
          {entry.skill_id && ' · ' + entry.skill_id}
        </h3>
      );
    }
    case 'skills-record': {
      const { change } = JSON.parse(body);
      return (
        <h3>
          {t('Plan for this matrix')} · {change.matrix_id} · {change.employee_id} ·{' '}
          {change.skill_id}
          {' · '}
          {change.clear_plan ? t('Clear') : change.planned_on}
        </h3>
      );
    }
    case 'save-target': {
      const { target }: SaveSkillTarget = JSON.parse(body);
      return (
        <h3>
          {t('Set target ·')} {target.employee_id} · {target.skill_id} {t('· Level')} {target.level}
        </h3>
      );
    }
    case 'skills-session': {
      const { session_id } = JSON.parse(body);
      return (
        <h3>
          {t('Update training session')} · {session_id}
        </h3>
      );
    }
    case 'skills-item': {
      const { link } = JSON.parse(body);
      return (
        <h3>
          {t('Link training item ·')} {link.skill_id}
        </h3>
      );
    }
    case 'skills-board': {
      const board: BoardChange = JSON.parse(body);
      return (
        <h3>
          {board.days ? t('Share live matrix') : t('Stop sharing live matrix')} · {board.matrix_id}
        </h3>
      );
    }
    case 'skills-pass': {
      const { subject, fingerprint } = JSON.parse(body);
      return (
        <h3>
          {fingerprint ? t('Issue') : t('Revoke')} ·{' '}
          {subject === 'STATION' ? (
            t('Training station')
          ) : (
            <>
              {t('Training slip')} <bdi dir="ltr">TR/{subject}</bdi>
            </>
          )}
        </h3>
      );
    }
    case 'skills-upload':
      return <h3>{t('Training evidence · Finish attaching the file after verification.')}</h3>;
    case 'skills-matrix': {
      const matrix = JSON.parse(body);
      return (
        <h3>
          {matrix.archived ? t('Archive') : t('Save')} {t('skills matrix ·')} {matrix.name} ·{' '}
          {matrix.employees.length} {t('people ·')} {matrix.skills.length} {t('skills')}
        </h3>
      );
    }
    case 'skills-group': {
      const group = JSON.parse(body);
      return (
        <h3>
          {group.archived ? t('Archive') : t('Save')} {t('training group ·')} {group.name} ·{' '}
          {group.members.length} {t('people')}
        </h3>
      );
    }
    case 'skills-observation':
    case 'assess': {
      const record: RecordAssessment = JSON.parse(body);
      return (
        <h3>
          {t('Assessment ·')} {record.employee_id} · {record.skill_id} ·{' '}
          {record.assessment.assessed_on} {t('· Level')} {record.assessment.level}
        </h3>
      );
    }
  }
}

export function LeanRecovery({ owner, recovery }: { owner: LeanOwner; recovery: Recovery }) {
  const t = useUiText();
  const book = useContext(LeanDraftContext);
  const task = useLeanTask();
  const { command, status } = recovery;
  const pairing = command.kind === 'sop-pair' || command.kind === 'skills-pair';
  function resume() {
    if (status === 'unconfirmed') return;
    if (status === 'verified') {
      // Leave completed editors, keeping the original scan or work link intact.
      if (
        [
          'save-cards',
          'confirm-labels',
          'kanban-bulk',
          'kanban-settings',
          'save-procedure',
          'save-target',
          'skills-matrix',
          'assess',
        ].includes(command.kind) &&
        !(command.kind === 'save-procedure' && book?.values.has(draftKey(command.scope, groupSlot)))
      )
        book?.values.delete(draftKey(command.scope, ['page']));
      if (command.kind === 'task-assign') showAssignedTask(book, recovery);
      if (command.kind === 'skills-people')
        book?.values.delete(draftKey(command.scope, ['people-mode']));
      if (
        [
          'skills-course',
          'skills-assign',
          'skills-people',
          'skills-group',
          'skills-session',
          'skills-matrix',
        ].includes(command.kind)
      )
        book?.values.delete(draftKey(command.scope, ['skills-route']));
      if (['confirm-labels', 'save-cards', 'kanban-bulk'].includes(command.kind))
        book?.values.delete(draftKey(command.scope, ['selection']));
    }
    owner.commands.clear();
  }
  return (
    <section className="lean-body lean-stack">
      <h2>
        {status === 'unconfirmed'
          ? t('Verify the original save')
          : status === 'verified'
            ? t('Save confirmed')
            : t('Save declined')}
      </h2>
      {status === 'unconfirmed' && (
        <p role="alert" className="lean-caution">
          {pairing
            ? t(
                'This code may have been created or closed. A new code replaces it. Each code expires within 15 minutes. Your draft is unchanged by this check.',
              )
            : t(
                'The service may have saved this work. Changes are locked until you verify it. Verification sends the original details and request ID again. If the service already recorded them, it returns the same receipt.',
              )}
        </p>
      )}
      {status === 'verified' && (
        <p
          role="status"
          className={recovery.receipt.outcome === 'held' ? 'lean-caution' : 'lean-confirm'}
        >
          {command.kind === 'skills-board'
            ? (JSON.parse(command.body) as BoardChange).days
              ? t('Live matrix shared')
              : t('Live matrix sharing stopped')
            : command.kind === 'sop-post'
              ? t('Visitor links updated')
              : pairing
                ? JSON.parse(command.body).action === 'close'
                  ? t('Phone disconnected')
                  : t(
                      'Phone pairing confirmed. If the code is no longer visible, create a new one.',
                    )
                : command.kind === 'sop-set-brand'
                  ? t('Company mark updated')
                  : command.kind === 'sop-set-feedback'
                    ? t('Feedback settings updated')
                    : command.kind === 'task-set-alerts'
                      ? t('Private alert preference saved.')
                      : command.kind === 'sop-request'
                        ? t('Procedure requested')
                        : command.kind === 'sop-start'
                          ? t('Timer started')
                          : command.kind === 'task-change' &&
                              recovery.receipt.outcome === 'cancelled'
                            ? t('Task cancelled')
                            : t(
                                command.kind === 'sop-organize'
                                  ? 'Saved'
                                  : receiptLabels[recovery.receipt.outcome],
                              )}
          {command.kind !== 'skills-board' &&
            command.kind !== 'sop-set-site-team' &&
            command.kind !== 'sop-organize' &&
            ' · ' + recovery.receipt.reference}
        </p>
      )}
      {status === 'verified' && command.kind === 'kanban-bulk' && (
        <KanbanBatchReceipt receipt={recovery.receipt} />
      )}
      {status === 'rejected' && (
        <p role="alert" className="lean-problem">
          {recovery.label
            ? t(recovery.label)
            : command.kind === 'skills-board'
              ? t('Service reply unavailable. Reopen the matrix to verify its sharing status.')
              : recovery.message}
        </p>
      )}
      <div className="lean-panel lean-stack tight">
        <SubmittedWork command={command} />
        <small>
          {t('Request ID ·')} {command.id}
        </small>
      </div>
      {status === 'unconfirmed' && task.error && (
        <p role="alert" className="lean-problem">
          {task.error}
        </p>
      )}
      <div className="lean-actions">
        {status === 'unconfirmed' && command.kind === 'sop-set-site-team' && task.error && (
          <p className="lean-caution">
            {t('Ask an administrator to check the saved site team before making another change.')}
          </p>
        )}
        {status === 'unconfirmed' && pairing && task.error && (
          <button type="button" disabled={task.busy} onClick={() => owner.commands.clear()}>
            {t('Leave this phone check')}
          </button>
        )}
        {status === 'unconfirmed' ? (
          <button
            type="button"
            className="lean-primary"
            disabled={task.busy}
            onClick={() => void task.run((signal) => owner.commands.retry(owner, signal))}
          >
            {task.busy ? t('Verifying…') : t('Verify original save')}
          </button>
        ) : (
          <button type="button" className="lean-primary" onClick={resume}>
            {t('Continue')}
          </button>
        )}
      </div>
    </section>
  );
}
