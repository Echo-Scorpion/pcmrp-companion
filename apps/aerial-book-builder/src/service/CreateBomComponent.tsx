import { useContext, useEffect, useRef, useState } from 'react';
import { Copy, FilePlus2, PackagePlus } from 'lucide-react';
import type { ComponentRequest, PartMasterFields } from './generated/types.gen';
import type { BomSearchOwner } from './bomPartSearch';
import type { openBom } from './engineeringBomClient';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import { hasPermission, UserAccessContext } from './userAccess';
import NewBomDialog from './NewBomDialog';
import DuplicateBomDialog from './DuplicateBomDialog';
import EngineeringPartDialog, { type PartIntent } from './EngineeringPartDialog';

type Props = {
  owner: BomSearchOwner;
  authority: Parameters<typeof openBom>[0];
  original?: string;
  onPick: (
    number: string,
    request?: ComponentRequest,
    fields?: PartMasterFields,
    submitted?: boolean,
  ) => void;
};

export default function CreateBomComponent({ owner, authority, original, onPick }: Props) {
  const [dialog, setDialog] = useState<'new' | 'duplicate' | PartIntent>();
  const access = useContext(UserAccessContext);
  const canAssignType = hasPermission(owner, access, 'assign_part_types');
  const canEdit = hasPermission(owner, access, 'edit_bom_drafts');
  if (!canEdit) return null;

  function finish(
    number: string,
    request?: ComponentRequest,
    fields?: PartMasterFields,
    submitted?: boolean,
  ) {
    setDialog(undefined);
    onPick(number, request, fields, submitted);
  }
  const selectBom = (number: string) => finish(number, { kind: 'bom' });
  const selectPart = (
    number: string,
    proposal_id: string,
    fields: PartMasterFields,
    submitted = false,
  ) => finish(number, { kind: 'part', proposal_id }, fields, submitted);
  const close = () => setDialog(undefined);
  return (
    <div className="bom-create-component" role="group" aria-label="Create a replacement">
      <button
        type="button"
        className="settings-button"
        onClick={() => setDialog({ mode: 'create' })}
      >
        <PackagePlus size={15} aria-hidden /> New part
      </button>
      <button type="button" className="settings-button" onClick={() => setDialog('new')}>
        <FilePlus2 size={15} aria-hidden /> New BOM
      </button>
      <button type="button" className="settings-button" onClick={() => setDialog('duplicate')}>
        <Copy size={15} aria-hidden /> Duplicate BOM
      </button>
      {typeof dialog === 'object' && (
        <EngineeringPartDialog
          canPurchase={hasPermission(owner, access, 'purchasing')}
          authority={authority}
          intent={dialog}
          canEdit={canEdit}
          canAssignType={canAssignType}
          onDuplicate={(partNumber) => setDialog({ mode: 'duplicate', partNumber })}
          onSaved={selectPart}
          onOpenEcns={(number, id, fields) => selectPart(number, id, fields, true)}
          onClose={close}
        />
      )}
      {dialog === 'new' && (
        <NewBomDialog
          authority={authority}
          owner={owner}
          canAssignType={canAssignType}
          onOpen={selectBom}
          onUseExisting={(number) => finish(number)}
          onClose={close}
        />
      )}
      {dialog === 'duplicate' && (
        <DuplicateBomDialog
          authority={authority}
          owner={owner}
          partNumber={original ?? ''}
          onOpen={selectBom}
          onClose={close}
        />
      )}
    </div>
  );
}

// Look up only the selected dependency. A teammate can submit a Preliminary
// while its parent stays open, so a cached stage could lead to the wrong page.
export function OpenComponentPart({
  part,
  proposalId,
  authority,
  onOpen,
}: {
  part: string;
  proposalId: string;
  authority: Props['authority'];
  onOpen: (number: string, submittedProposal?: string) => void;
}) {
  const task = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => task.current?.abort(), []);
  async function open() {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    setError('');
    try {
      const result = await readBomWorkspace(
        authority,
        {
          action: 'part_detail',
          part_number: part,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const draft = result.draft;
      if (
        result.part_number !== part ||
        draft?.part_number !== part ||
        draft.proposal_id !== proposalId ||
        draft.status === 'returned'
      ) {
        setError(
          'The ECN for ' +
            part +
            ' changed. Enter its number again in Replacement part and confirm the usage.',
        );
        return;
      }
      onOpen(part, draft.status === 'preliminary' ? undefined : proposalId);
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof Error ? reason.message : 'Could not check the part ECN. Try again.',
        );
    } finally {
      task.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <>
      <button type="button" className="bom-link" disabled={busy} onClick={() => void open()}>
        {busy ? 'Checking ' : 'Open '}
        {part}
      </button>
      {error && <span role="alert">{error}</span>}
    </>
  );
}
