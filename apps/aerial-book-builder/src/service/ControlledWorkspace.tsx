import { usePageBack } from './documentFiling/workspaceBack';
import { Activity, useContext, useState, type ReactNode } from 'react';
import { CircleHelp, ClipboardCheck, Files, Plus, RefreshCw } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { ControlledAccess, type ControlledRights } from './ControlledAccess';
import { ControlledVisit, type ControlledDesk } from './ControlledVisit';
import { ControlledCatalog } from './ControlledCatalog';
import { ControlledEditor } from './ControlledEditor';
import { ControlledBatch } from './controlledBatch/ControlledBatch';
import { ControlledActivation } from './useControlledTask';
import { copyAccess } from './controlledIntake/copyAccess';
import type { CopyOffer } from './controlledIntake/ControlledCopy';
import type { LinkedCopy } from './controlledIntake/linkedFile';
import { cleanScope, scopeText } from './controlledModel';
import type {
  ControlledPageProps,
  ControlledSystem,
  WorkQuery,
  WorkSelection,
} from './controlledClient';
import type { ControlledReceipt, ControlledScope } from './generated/types.gen';
import type { LibraryDetail } from './controlledLibrary';
import './controlled.css';
import './controlledLibrary.css';

type Props = ControlledPageProps & {
  system: ControlledSystem;
  library?: { close: () => void; render: (offer?: CopyOffer) => ReactNode };
};
type DeskProps = Props & ControlledRights & ControlledDesk;
type Selection = WorkSelection | undefined;
type DeskLocation = { query: WorkQuery; selection?: Selection };

function Desk(props: DeskProps) {
  const { system, target, initialSelection, supervisor, onLinked, onHelp } = props;
  const forms = system === 'forms';
  const work = cleanScope(target ?? {});
  const [query, setQuery] = useState<WorkQuery>(() => ({
    // The supervisor's Choose action in My Work supplies the target alone.
    // An existing pin always arrives with its own link identity.
    view:
      initialSelection?.code || (supervisor && work.job && work.operation && !initialSelection)
        ? 'catalog'
        : forms || initialSelection?.link_id || Object.keys(work).length
          ? 'links'
          : 'catalog',
    scope: work,
  }));
  const [selected, setSelected] = useState<Selection>(initialSelection);
  const [basis, setBasis] = useState<LibraryDetail | null>();
  const [linkedCopy, setLinkedCopy] = useState<LinkedCopy>();
  const [batch, setBatch] = useState(false);
  const [batchLocked, setBatchLocked] = useState(false);
  const [restore, setRestore] = useState(false);
  const [wordStart, setWordStart] = useState(false);
  const [trail, setTrail] = useState<DeskLocation[]>([]);
  const [grid, setGrid] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [help, setHelp] = useState(false);
  const activation = useContext(ControlledActivation);
  const [notice, setNotice] = useState<{ activation: typeof activation; message: string }>();
  const { dirty, setDirty, pending } = props;
  const canAddSeveral =
    supervisor && !forms && !initialSelection?.link_id && !Object.keys(work).length;
  const editing = batch || basis !== undefined;
  function leave() {
    if (
      dirty &&
      !window.confirm(
        batch
          ? 'Leave this group and clear local files and edits? Saved approvals stay in the library. Check history for any interrupted approval.'
          : 'Discard unsaved changes and leave this record?',
      )
    )
      return false;
    setDirty(false);
    setNotice(undefined);
    return true;
  }
  function load(next: WorkQuery, selection?: Selection) {
    setLinkedCopy(undefined);
    setBatch(false);
    setBatchLocked(false);
    setQuery(next.view === 'history' ? next : { ...next, scope: work });
    setRestore(false);
    setWordStart(false);
    setSelected(selection);
    setBasis(undefined);
    setEpoch((n) => n + 1);
  }
  function browse(next: WorkQuery, selection?: Selection) {
    if (!leave()) return;
    if (next.view !== query.view)
      setTrail((history) => [...history.slice(-15), { query, selection: selected }]);
    load(next, selection);
  }
  function drill(current: WorkSelection, next: WorkQuery, selection?: Selection) {
    if (!leave()) return;
    if (next.view !== query.view || next.code !== query.code || next.revision !== query.revision)
      setTrail((history) => [...history.slice(-7), { query, selection: current }]);
    load(next, selection);
  }
  function goBack() {
    const previous = trail.at(-1);
    if (!previous || !leave()) return;
    setTrail((history) => history.slice(0, -1));
    load(previous.query, previous.selection);
  }
  function edit(detail?: LibraryDetail, restore = false, word = false) {
    if (!leave()) return;
    setLinkedCopy(undefined);
    setBasis(detail ?? null);
    setRestore(restore);
    setWordStart(word);
  }
  function saved(receipt: ControlledReceipt, message: string, scope?: ControlledScope) {
    setDirty(false);
    const link_id = receipt.link_id;
    if (link_id || editing) setTrail([]);
    if (link_id) load({ view: 'links' }, { link_id });
    else if (query.view === 'history' && !editing)
      load(query, { code: receipt.code, revision: receipt.revision });
    else load({ view: 'catalog' }, { code: receipt.code, revision: receipt.revision });
    setNotice({ activation, message });
    if (scope) onLinked?.(receipt, scope);
  }
  function copyOffer(): CopyOffer | undefined {
    const { library, session } = props;
    if (!library || forms || !supervisor) return;
    if (editing || dirty || pending)
      return 'Finish or cancel your work in Controlled documents before starting a copy.';
    if (!canAddSeveral)
      return 'Open Documents outside the current job or work link to start a controlled copy.';
    return {
      check: copyAccess(session),
      start: (file) => {
        setLinkedCopy(file);
        setBasis(null);
        setRestore(false);
        setWordStart(false);
        setDirty(true);
        setNotice(undefined);
        library.close();
      },
    };
  }
  usePageBack(
    system,
    props.active &&
      !props.library &&
      !pending &&
      basis === undefined &&
      (batch || trail.length > 0),
    () => {
      if (batchLocked) return;
      if (batch) {
        if (leave()) setBatch(false);
      } else goBack();
    },
  );
  const workspace = (
    <div className="cd-workspace">
      <PageHeader
        icon={forms ? ClipboardCheck : Files}
        title={forms ? 'Dynamic Forms' : 'Documents'}
        actions={
          <>
            <button
              type="button"
              className="workspace-button"
              aria-expanded={onHelp ? undefined : help}
              onClick={() => (onHelp ? onHelp() : setHelp(!help))}
            >
              <CircleHelp size={15} />
              Quick tip
            </button>
            {!editing && (
              <>
                <button
                  type="button"
                  className="workspace-button"
                  onClick={() => browse(query, selected)}
                >
                  <RefreshCw size={15} />
                  Refresh
                </button>
                {canAddSeveral && (
                  <button
                    type="button"
                    className="workspace-button"
                    onClick={() => {
                      if (leave()) setBatch(true);
                    }}
                  >
                    <Files size={15} />
                    Add several documents
                  </button>
                )}
                {supervisor && (
                  <button type="button" className="workspace-primary" onClick={() => edit()}>
                    <Plus size={15} />
                    {forms ? 'Design form' : 'New document'}
                  </button>
                )}
              </>
            )}
          </>
        }
      />
      {pending && (
        <aside className="cd-help cd-stack" aria-label="Requested work">
          <p role="status">
            {dirty ? 'You have unsaved changes. ' : ''}Open {pending.label}?
          </p>
          <div className="cd-actions">
            <button type="button" className="workspace-button" onClick={pending.stay}>
              {dirty ? 'Keep editing' : 'Stay here'}
            </button>
            <button
              type="button"
              className="workspace-button"
              disabled={batchLocked}
              onClick={pending.open}
            >
              {dirty ? 'Discard changes and open' : 'Open requested work'}
            </button>
          </div>
        </aside>
      )}
      {help && (
        <section className="cd-help cd-stack" aria-label="How to use this page">
          <h2>{forms ? 'Record work on the issued revision' : 'Choose the right revision'}</h2>
          {forms ? (
            <p>
              Start in Issued forms. Check the job, serial and operation. Save a draft before
              leaving or sign a completed form. A supervisor can issue approved templates and
              correct signed evidence with a reason. Earlier responses stay printable.
            </p>
          ) : (
            <p>
              Use the library to review an approval or look under Pinned to work for the exact
              revision an operation received. Supervisors can upload an authorized PDF or image,
              approve it and pin it to a job. This leaves Drawings, SharePoint and Book printing
              unchanged.
            </p>
          )}
          <p>
            Press / to search by number, part, serial, operation or words in the instructions. Use
            Filters for a folder, tag or date. Choose Needs review to see work pinned to a
            superseded or withdrawn revision. Check with a supervisor before using it.
          </p>
        </section>
      )}
      {notice?.activation === activation && (
        <p className="cd-notice" role="status">
          {notice.message}
        </p>
      )}
      {Object.keys(work).length > 0 && (
        <div className="cd-target cd-actions">
          <span>{scopeText(work)}</span>
          <button
            type="button"
            className="workspace-button"
            onClick={() => {
              if (leave()) props.changeWork();
            }}
          >
            Show all work
          </button>
        </div>
      )}
      {batch && canAddSeveral ? (
        <div className="cd-scroll">
          <ControlledBatch
            client={props.client}
            editBom={props.editBom}
            setDirty={setDirty}
            setLocked={setBatchLocked}
            close={(selection) => browse({ view: 'catalog' }, selection)}
          />
        </div>
      ) : basis !== undefined ? (
        <div
          className="cd-scroll"
          onChangeCapture={(event) => {
            if (!(event.target as HTMLElement).closest('[data-browse-only]')) setDirty(true);
          }}
        >
          <ControlledEditor
            {...props}
            basis={basis ?? undefined}
            linkedCopy={linkedCopy}
            restore={restore}
            startWordEdit={wordStart}
            onDirty={() => setDirty(true)}
            onClose={() => {
              if (leave()) {
                setBasis(undefined);
                setLinkedCopy(undefined);
              }
            }}
            onDone={(receipt) =>
              saved(receipt, 'Revision approved. New work can use this revision.')
            }
          />
        </div>
      ) : (
        <div className="cd-browser">
          <ControlledCatalog
            {...props}
            key={epoch}
            query={query}
            selected={selected}
            grid={grid}
            setGrid={setGrid}
            browse={browse}
            drill={drill}
            goBack={trail.length ? goBack : undefined}
            select={(selection) => {
              if (!leave()) return;
              // Starting an already selected record again must also reset its editor.
              if (dirty) load(query, selection);
              else setSelected(selection);
            }}
            edit={edit}
            saved={saved}
          />
        </div>
      )}
    </div>
  );
  if (forms) return workspace;
  return (
    <>
      <Activity mode={props.library ? 'hidden' : 'visible'}>{workspace}</Activity>
      {props.library?.render(copyOffer())}
    </>
  );
}

export function ControlledWorkspace(props: Props) {
  return (
    <ControlledAccess {...props} viewingLibrary={!!props.library}>
      {(rights) => (
        <ControlledVisit {...props} active={props.active && !props.library}>
          {(desk) => <Desk {...props} {...rights} {...desk} />}
        </ControlledVisit>
      )}
    </ControlledAccess>
  );
}
