import { useContext, useId, useState } from 'react';
import { FilePlus2 } from 'lucide-react';
import { BomScope, BomIdentities } from './BomScopeLifecycle';
import BomNumberCheck from './BomNumberCheck';
import BomNumberSuggestion, { type NumberSelection } from './BomNumberSuggestion';
import { BomReview } from './BomReview';
import { BomRevisionHistory } from './BomRevisionHistory';
import { StageImport, StageReplacement, ChangeSets } from './BomBulkChanges';
import { UserAccessContext, hasPermission } from './userAccess';
import { ErrorLine } from './BomWorkflowFields';
import { submitBomCommand, useBomOperation, type WorkflowProps } from './bomWorkflowShared';
import { openBom } from './engineeringBomClient';
import type { BomTask } from './BomTasks';
import './bomWorkflow.css';

export default function EngineeringBomWorkflow({
  task,
  onVariant,
  ...props
}: WorkflowProps & {
  task: BomTask;
  onVariant: () => void;
}) {
  const [epoch, setEpoch] = useState(0);
  const [resumed, setResumed] = useState<{
    part: string;
    selection: NonNullable<WorkflowProps['selected']>;
  } | null>(null);
  const [previousTask, setPreviousTask] = useState(task);
  if (previousTask !== task) {
    setPreviousTask(task);
    if (task !== 'scope') setResumed(null);
  }
  const canApprove = hasPermission(props.owner, useContext(UserAccessContext), 'release_boms');
  return (
    <div className="bom-workflow">
      <div key={props.bom.parent_part_number} className="bom-workflow-content">
        {task === 'scope' && (
          <BomScope
            key={resumed?.selection.line.line_id ?? props.selected?.line.line_id ?? 'none'}
            {...props}
            selected={resumed?.selection ?? props.selected}
            initialVariant={resumed?.part}
          />
        )}
        {task === 'history' && <BomRevisionHistory {...props} />}
        {task === 'release' && <BomReview key={props.bom.draft?.revision ?? 0} {...props} />}
        {task === 'replace' && (
          <StageReplacement
            {...props}
            initialPart={props.selected?.line.part_number ?? props.bom.parent_part_number}
            onStaged={() => setEpoch((n) => n + 1)}
          />
        )}
        {task === 'import' && <StageImport {...props} onStaged={() => setEpoch((n) => n + 1)} />}
        {task === 'changes' && (
          <ChangeSets
            {...props}
            parent={props.bom.parent_part_number}
            epoch={epoch}
            canApprove={canApprove}
            onChanged={() => setEpoch((n) => n + 1)}
          />
        )}
        {task === 'identities' && (
          <BomIdentities
            {...props}
            resumeVariant={(part, selection) => {
              setResumed({ part, selection });
              onVariant();
            }}
          />
        )}
      </div>
    </div>
  );
}

export function EngineeringBomDraftList({
  authority,
  owner,
  onOpen,
}: Pick<WorkflowProps, 'authority' | 'owner' | 'onOpen'>) {
  const canRequest = hasPermission(owner, useContext(UserAccessContext), 'edit_bom_drafts');
  return canRequest ? <RequestParent authority={authority} onOpen={onOpen} /> : null;
}

function RequestParent({ authority, onOpen }: Pick<WorkflowProps, 'authority' | 'onOpen'>) {
  const [opened, setOpened] = useState(false);
  const panelId = useId();
  const [offer, setOffer] = useState<NumberSelection | null>(null);
  const [part, setPart] = useState(''),
    [description, setDescription] = useState(''),
    [reason, setReason] = useState('');
  const storageKey = 'pcmrp:requested-bom-parents:' + JSON.stringify(authority.context);
  const [pending, setPending] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
      return Array.isArray(saved) ? saved.filter((p): p is string => typeof p === 'string') : [];
    } catch {
      return [];
    }
  });
  const { busy, error, run } = useBomOperation();
  function remember(parts: string[]) {
    localStorage.setItem(storageKey, JSON.stringify(parts));
    setPending(parts);
  }
  return (
    <>
      <button
        className="settings-button"
        type="button"
        aria-expanded={opened}
        aria-controls={opened ? panelId : undefined}
        onClick={() => setOpened(!opened)}
      >
        <FilePlus2 size={15} aria-hidden="true" />
        Track an external part request
      </button>
      {opened && (
        <section
          id={panelId}
          className="bom-workflow bom-workflow-panel bom-parent-request"
          aria-label="New parent part request"
        >
          <p>
            Track an assembly number someone will create in pc/MRP. Use New BOM to create an
            assembly through ECNs.
          </p>
          <label>
            New parent part number
            <input
              value={part}
              onChange={(e) => {
                setOffer(null);
                setPart(e.target.value.toUpperCase());
              }}
            />
          </label>
          {!offer && (
            <BomNumberCheck key={part} authority={authority} number={part} disabled={busy} />
          )}
          <BomNumberSuggestion
            authority={authority}
            scope={{ origin_role: 'parent' }}
            disabled={busy}
            accepted={offer}
            onSelect={(value) => {
              setOffer(value);
              setPart(value?.part_number ?? '');
            }}
          />
          <label>
            Description
            <input value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <label>
            Reason
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button
            disabled={busy || !part.trim() || !reason.trim() || !description.trim()}
            onClick={() =>
              void run(
                (signal) =>
                  submitBomCommand(
                    authority,
                    {
                      action: 'request_part',
                      part_number: part.trim(),
                      description,
                      reason,
                      origin_role: 'parent',
                      number_offer_id: offer?.offer_id,
                    },
                    signal,
                  ),
                () => {
                  remember([...new Set([...pending, part.trim()])]);
                  setOffer(null);
                  setPart('');
                  setDescription('');
                  setReason('');
                },
              )
            }
          >
            Track part number
          </button>
          {pending.length > 0 && (
            <>
              <h4>Requested parent parts</h4>
              <p>Open the BOM after its part number appears in the next pc/MRP refresh.</p>
              {pending.map((p) => (
                <button
                  key={p}
                  disabled={busy}
                  onClick={() =>
                    void run(
                      (signal) => openBom(authority, p, signal),
                      (result) => {
                        remember(pending.filter((n) => n !== p));
                        onOpen(result.parent_part_number);
                      },
                    )
                  }
                >
                  Open requested parent {p}
                </button>
              ))}
            </>
          )}
          <ErrorLine error={error} />
        </section>
      )}
    </>
  );
}
