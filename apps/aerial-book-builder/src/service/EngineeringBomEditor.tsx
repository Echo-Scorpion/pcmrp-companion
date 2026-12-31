import { useBomOwner } from './useBomOwner';
import { useSessionWork } from './sessionWork';
import { revisionName } from './bomRevisionLabel';
import DuplicateBomDialog from './DuplicateBomDialog';
import AssemblyCopyDialog from './AssemblyCopyDialog';
import {
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import { ClipboardCheck, GitBranch, List, RefreshCw, Save, Undo2 } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { StageReplacement, ChangeSets } from './BomBulkChanges';
import { BomPartPicker } from './BomPartPicker';
import { OpenComponentPart } from './CreateBomComponent';
import { mergeOccurrenceDetails } from './bomMergeChoices';
import type { PickedPart } from './bomPartSearch';
import { BomCopy } from './BomCopy';
import { PartNumberLink } from './PartNumberLink';
import EngineeringBomTable, { type FocusBomLine, type TableBookmark } from './EngineeringBomTable';
import { currentSelection, firstLineIssue, revealBomLine } from './bomEditorPaths';
import { BomUsageReview } from './BomUsageReview';
import { BomBlockerButton } from './BomReadinessDialog';
import EngineeringBomCatalog, { type CatalogNavigation } from './EngineeringBomCatalog';
import EngineeringBomWorkflow, { EngineeringBomDraftList } from './EngineeringBomWorkflow';
import EngineeringBomAnalysis from './EngineeringBomAnalysis';
import EngineeringBomDetails from './EngineeringBomDetails';
import BomOccurrencePanel from './BomOccurrencePanel';
import { BomOperationSheet } from './BomOccurrenceReports';
import { analysisBasis, usesCapturedLines, type RestartBasis } from './bomOccurrenceScope';
import BomMultiAdd from './BomMultiAdd';
import { BomRenumber } from './BomRenumber';
import { BomPartType, BomPartTypes } from './BomPartTypes';
import { useBomTypeAssignments } from './bomTypeAssignments';
import ExcelExport from './ExcelExport';
import { workingBomWorkbook } from './engineeringExcel';
import type { PolicyCommands } from './policyCommands';
import { openBom, saveBomDraft, type EngineeringBom } from './engineeringBomClient';
import {
  editableLines,
  visibleLines,
  writableLine,
  componentRequests,
  componentRequirements,
  unitConfirmations,
  moveOccurrence,
  moveOccurrenceTo,
  insertOccurrences,
  newOccurrence,
  type VisibleLine,
  type BomBranchChoice,
  retainedCopyOrigins,
  type BomCopyOrigin,
  type EditableLine,
} from './engineeringBomLines';
import type { InventorySession } from './inventorySession';
import type { BomAnalysisQuery, InventoryResponse } from './generated/types.gen';
import { hasPermission, UserAccessContext } from './userAccess';
import { NativeBomComments } from './BomRoutingEditor';
import {
  changedRoutingEdit,
  encodeCommentText,
  officialSlots,
  proposeComments,
  type RoutingEdit,
} from './nativeBomComments';
import { BomTasks, type BomTask, type EditorTask, type BulkTask } from './BomTasks';
import './engineeringBom.css';

function isAnalysisTask(task: BomTask): task is BomAnalysisQuery['mode'] {
  return task === 'find' || task === 'where_used' || task === 'structure' || task === 'planning';
}

type Owner = Pick<InventoryResponse, 'role' | 'context'>;
export type BomNavigation = { capture: () => () => void; isSaving: () => boolean };
type Props = {
  navigation: Ref<BomNavigation>;
  onNavigateWithin: () => void;
  session: InventorySession;
  commands?: PolicyCommands | null;
  active: boolean;
  bulk?: boolean;
  initialPart?: string;
  initialRequest?: number;
  onOpenProposals?: (part: string, revision: number, sourceRevision: string) => void;
  onOpenComponentPart?: (part: string, submittedProposal?: string) => void;
  refreshEpoch?: number;
};
type Document = {
  bom: EngineeringBom;
  rows: EditableLine[];
  comment: string;
  routing: RoutingEdit | null;
  commentText?: string;
  commentError?: string;
  saveDescription?: string;
  copyOrigins: BomCopyOrigin[];
  dirty: boolean;
  restarted: RestartBasis;
};
type Request = { part: string; remember?: boolean };

const restartMessage =
  'In BOM Editor, choose Find BOMs, then New BOM to review the change from Part to Assembly again.';

function needsFirstBomRestart(bom: EngineeringBom) {
  return (
    bom.declined_through != null &&
    !bom.draft &&
    !bom.new_design &&
    bom.part_kind === 'P' &&
    !bom.source_lines.length
  );
}

function fromBom(bom: EngineeringBom): Document {
  const useCaptured = usesCapturedLines(bom);
  return {
    bom,
    copyOrigins: [],
    comment:
      (useCaptured ? bom.source_comment : (bom.draft?.header_comment ?? bom.source_comment)) ?? '',
    routing: useCaptured ? null : (bom.draft?.routing_edit ?? null),
    rows: editableLines(useCaptured ? bom.source_lines : (bom.draft?.lines ?? bom.source_lines)),
    dirty: false,
    restarted: useCaptured ? 'captured' : null,
  };
}
function message(e: unknown) {
  return e instanceof Error
    ? e.message
    : 'The BOM could not be loaded. Check the connection and retry.';
}

function Workspace({
  owner,
  navigation,
  onNavigateWithin,
  onAccessLost,
  active,
  bulk = false,
  initialPart,
  initialRequest,
  onOpenProposals,
  onOpenComponentPart,
  refreshEpoch = 0,
}: Omit<Props, 'session'> & { owner: Owner; onAccessLost: () => void }) {
  const authority = useMemo(
    () => ({ context: owner.context, onAccessLost }),
    [owner, onAccessLost],
  );
  const permissions = useContext(UserAccessContext);
  const assignedTypes = useBomTypeAssignments();
  const canEdit = hasPermission(owner, permissions, 'edit_bom_drafts');
  const canApprove = hasPermission(owner, permissions, 'release_boms');
  const [doc, setDoc] = useState<Document | null>(null);
  const [editingDescription, setEditingDescription] = useState(false);
  const [copying, setCopying] = useState(false);
  const [screen, setScreen] = useState<'catalog' | 'document'>('catalog');
  const [editorTask, setEditorTask] = useState<EditorTask>('components');
  const [bulkTask, setBulkTask] = useState<BulkTask>('replace');
  const task = bulk ? bulkTask : editorTask;
  const [selected, setSelected] = useState<VisibleLine | null>(null);
  const [tablePoint, setTablePoint] = useState<TableBookmark>();
  const [batch, setBatch] = useState<{ line?: string; after?: boolean }>();
  const [catalogEpoch, setCatalogEpoch] = useState(0);
  const tableNav = useRef<() => TableBookmark>(null);
  const focusLine = useRef<FocusBomLine>(null);
  const descriptionField = useRef<HTMLInputElement>(null);
  const catalogNav = useRef<CatalogNavigation>(null);
  const outer = useRef<HTMLElement>(null);
  const scrollRestore = useRef<number | null>(null);
  // A navigation entry records where to return, never which edits to restore.
  // The current document owns its undo history, even after another tab saves it.
  const docs = useRef(new Map<string, { doc: Document; undo: Document[]; task: EditorTask }>());
  const [parked, setParked] = useState<string[]>([]);
  const undo = useRef<Document[]>([]);
  const [load, setLoad] = useState<Request | null>(null);
  const [pending, setPending] = useState<Request | null>(null);
  const [failure, setFailure] = useState<{ text: string; retry?: Request } | null>(null);
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);
  const confirmWork = useSessionWork('bom-editor', saving ? 'pending' : null);
  useSessionWork(
    'bom-editor',
    'draft',
    parked.length + Number(!!doc?.dirty && !saving && !parked.includes(doc.bom.parent_part_number)),
  );
  const [tableEpoch, setTableEpoch] = useState(0);
  const [childVersions, setChildVersions] = useState<BomBranchChoice[]>([]);
  const [renumberParent, setRenumberParent] = useState('');
  const saveTask = useRef<AbortController | null>(null);
  const [seen, setSeen] = useState('');
  const [confirmRestart, setConfirmRestart] = useState(false);
  const requestKey = JSON.stringify([initialPart, initialRequest]);

  useLayoutEffect(() => {
    if (doc) {
      docs.current.delete(doc.bom.parent_part_number);
      docs.current.set(doc.bom.parent_part_number, { doc, undo: undo.current, task: editorTask });
      if (docs.current.size > 64) {
        const oldest = [...docs.current].find(([, value]) => !value.doc.dirty);
        if (oldest) docs.current.delete(oldest[0]);
      }
    }
  }, [doc, editorTask]);
  useLayoutEffect(() => {
    if (scrollRestore.current !== null && outer.current) {
      outer.current.scrollTop = scrollRestore.current;
      scrollRestore.current = null;
    }
  }, [screen, tableEpoch]);
  useImperativeHandle(
    navigation,
    () => ({
      isSaving: () => saveTask.current !== null,
      capture: () => {
        const parent = doc?.bom.parent_part_number;
        const grid = tableNav.current?.();
        const restoreCatalog = catalogNav.current?.();
        const top = outer.current?.scrollTop ?? 0;
        return () => {
          setPending(null);
          setFailure(null);
          setSaved('');
          setLoad(null);
          setBatch(undefined);
          setConfirmRestart(false);
          setScreen(screen);
          setEditorTask(editorTask);
          setBulkTask(bulkTask);
          scrollRestore.current = top;
          if (screen === 'catalog') restoreCatalog?.();
          setParked(
            [...docs.current].flatMap(([number, entry]) =>
              entry.doc.dirty && (number !== parent || screen === 'catalog') ? [number] : [],
            ),
          );
          if (parent) {
            const cached = docs.current.get(parent);
            if (cached) {
              setDoc(cached.doc);
              undo.current = cached.undo;
            } else setLoad({ part: parent });
          }
          setSelected(selected);
          setTablePoint(grid);
          setTableEpoch((n) => n + 1);
        };
      },
    }),
    [doc, screen, selected, editorTask, bulkTask],
  );
  if (initialPart && active && !saving && requestKey !== seen) {
    setSeen(requestKey);
    setScreen('document');
    if (doc?.bom.parent_part_number !== initialPart) {
      const next = { part: initialPart };
      if (doc?.dirty) setPending(next);
      else setLoad(next);
    } else if (!doc.dirty) {
      setLoad({ part: initialPart });
    }
  }
  const [seenRefresh, setSeenRefresh] = useState(refreshEpoch);
  if (active && !load && !saving && refreshEpoch !== seenRefresh) {
    setSeenRefresh(refreshEpoch);
    setCatalogEpoch((n) => n + 1);
    if (
      doc &&
      !doc.dirty &&
      !pending &&
      !(initialPart && requestKey !== seen) &&
      screen === 'document'
    )
      setLoad({ part: doc.bom.parent_part_number });
  }
  useEffect(() => {
    if (!load) return;
    const task = new AbortController();
    const cached = docs.current.get(load.part);
    if (cached?.doc.dirty && load.part !== doc?.bom.parent_part_number) {
      setDoc(cached.doc);
      setEditorTask(cached.task);
      setScreen('document');
      setSelected(null);
      setTablePoint(undefined);
      setTableEpoch((n) => n + 1);
      setLoad(null);
      setSaved('');
      undo.current = cached.undo;
      setParked((list) => list.filter((number) => number !== load.part));
      return;
    }
    void openBom(authority, load.part, task.signal)
      .then((bom) => {
        if (task.signal.aborted) return;
        if (bom.parent_part_number !== doc?.bom.parent_part_number) setEditorTask('components');
        setDoc(fromBom(bom));
        setScreen('document');
        setTablePoint(undefined);
        setBatch(undefined);
        setSelected(null);
        undo.current = [];
        setFailure(null);
        setSaved('');
        setConfirmRestart(false);
        setTableEpoch((n) => n + 1);
      })
      .catch((e) => {
        if (!task.signal.aborted) setFailure({ text: message(e), retry: load });
      })
      .finally(() => {
        if (!task.signal.aborted) setLoad(null);
      });
    return () => task.abort();
  }, [load, authority, doc?.bom.parent_part_number]);
  useEffect(() => () => saveTask.current?.abort(), []);
  const stale =
    !!doc?.bom.draft &&
    doc.bom.draft.source_fingerprint !== doc.bom.source_fingerprint &&
    !doc.restarted;
  const awaitingCapture = doc?.bom.native_release?.state === 'awaiting_capture';
  const restartFirstBom = !!doc && needsFirstBomRestart(doc.bom);
  const mayEditBom = canEdit && !awaitingCapture && !restartFirstBom;
  const editable = mayEditBom && !stale && !saving && !load;
  function request(part: string, refresh = false) {
    if (saving) return;
    if (!refresh && screen === 'document' && part === doc?.bom.parent_part_number) return;
    // New BOM can replace a declined first draft while the catalog is open.
    if (!refresh && part === doc?.bom.parent_part_number && !restartFirstBom) {
      onNavigateWithin();
      setScreen('document');
      return;
    }
    setFailure(null);
    setConfirmRestart(false);
    if (doc?.dirty) setPending({ part, remember: !refresh });
    else {
      if (!refresh) onNavigateWithin();
      setLoad({ part });
    }
  }
  function selectTask(next: BomTask) {
    if (next === task) return;
    onNavigateWithin();
    if (next === 'replace' || next === 'import' || next === 'changes') setBulkTask(next);
    else setEditorTask(next);
    if (outer.current) outer.current.scrollTop = 0;
  }
  function edit(change: (rows: EditableLine[]) => EditableLine[]) {
    if (!editable) return;
    setSaved('');
    setFailure(null);
    if (!doc) return;
    try {
      const rows = change(doc.rows);
      if (rows === doc.rows) return;
      undo.current = [...undo.current.slice(-39), doc];
      setDoc({ ...doc, rows, dirty: true });
    } catch (e) {
      setFailure({ text: message(e) });
    }
  }
  function add(part: PickedPart) {
    if (part.partno === doc?.bom.parent_part_number) {
      setFailure({ text: 'A part cannot be a component of itself.' });
      return;
    }
    edit((rows) => insertOccurrences(rows, rows.length, [newOccurrence(part)]));
  }
  function editComment(comment: string) {
    if (!editable || !doc) return;
    undo.current = [...undo.current.slice(-39), doc];
    setDoc({ ...doc, comment, dirty: true });
    setSaved('');
  }
  function editRouting(text?: string) {
    if (!editable || !doc) return;
    undo.current = [...undo.current.slice(-39), doc];
    const encoded = text === undefined ? undefined : encodeCommentText(text);
    const routing =
      encoded && doc.bom.source_routing
        ? encoded.error
          ? doc.routing
          : proposeComments(doc.bom.source_routing, encoded.slots)
        : null;
    setDoc({ ...doc, routing, commentText: text, commentError: encoded?.error, dirty: true });
    setSaved('');
    setFailure(null);
  }
  const originalBounds = useMemo(
    () =>
      new Map(
        [...(doc?.bom.source_lines ?? []), ...(doc?.bom.draft?.lines ?? [])].map((line) => [
          line.line_id,
          line,
        ]),
      ),
    [doc?.bom],
  );
  const invalid = doc ? firstLineIssue(doc.rows, originalBounds) : null;
  const validLines = useMemo(
    () => (doc && !invalid ? doc.rows.map(writableLine) : undefined),
    [doc, invalid],
  );
  const detail = doc ? currentSelection(doc.bom.parent_part_number, doc.rows, selected) : null;
  const selectedIndex = detail?.depth === 0 ? detail.ordinal - 1 : -1;
  if (doc && selected && !detail) setSelected(null);
  const canSave =
    editable &&
    doc &&
    !invalid &&
    !doc.commentError &&
    (doc.dirty || (!doc.bom.draft && doc.rows.length > 0));
  const showReviewShortcut =
    !bulk &&
    canEdit &&
    doc?.bom.review_queue_available &&
    doc.bom.draft &&
    !doc.restarted &&
    task !== 'release';
  const sourceNativeComments = officialSlots(doc?.bom.source_routing);
  const requirements = useMemo(() => componentRequirements(doc?.rows ?? []), [doc?.rows]);
  const shownNativeComments = doc?.routing?.slots ?? sourceNativeComments;
  async function save(next?: Request) {
    if (!doc || !canSave || saveTask.current) return;
    const task = new AbortController();
    saveTask.current = task;
    setSaving(true);
    setFailure(null);
    setSaved('');
    try {
      const result = await saveBomDraft(
        authority,
        {
          parent_part_number: doc.bom.parent_part_number,
          source_fingerprint: doc.bom.source_fingerprint,
          expected_revision: doc.bom.draft?.revision ?? 0,
          ...(doc.bom.declined_through != null && { declined_through: doc.bom.declined_through }),
          header_comment: doc.comment,
          ...(doc.bom.review_queue_available &&
            doc.saveDescription?.trim() && { save_description: doc.saveDescription.trim() }),
          routing_edit: changedRoutingEdit(doc.bom.draft?.routing_edit ?? null, doc.routing),
          unit_confirmations: unitConfirmations(doc.rows),
          ...componentRequests(
            doc.rows,
            doc.bom.draft?.lines.some((line) => !!line.component_request),
          ),
          ...(doc.copyOrigins.length
            ? { copy_origins: retainedCopyOrigins(doc.copyOrigins, doc.rows) }
            : {}),
          lines: doc.rows.map(writableLine),
        },
        task.signal,
      );
      if (task.signal.aborted) return;
      setDoc(fromBom(result));
      setParked((list) => list.filter((number) => number !== result.parent_part_number));
      undo.current = [];
      setCatalogEpoch((n) => n + 1);
      setSaved('Preliminary saved.');
      confirmWork?.('bom-editor');
      if (next) {
        if (next.remember) onNavigateWithin();
        setPending(null);
        setLoad(next);
      }
    } catch (e) {
      if (!task.signal.aborted) setFailure({ text: message(e) });
    } finally {
      if (!task.signal.aborted) {
        saveTask.current = null;
        setSaving(false);
      }
    }
  }
  return (
    <>
      <PageHeader
        icon={GitBranch}
        title={bulk ? 'BOM Bulk Changes' : 'BOM Editor'}
        actions={
          <>
            {doc && (
              <button
                className="settings-button"
                disabled={saving}
                onClick={() => {
                  onNavigateWithin();
                  if (screen === 'document') setTablePoint(tableNav.current?.());
                  setScreen(screen === 'catalog' ? 'document' : 'catalog');
                }}
              >
                <List size={16} />
                {screen === 'catalog' ? 'Return to open BOM' : 'Find BOMs'}
              </button>
            )}
            {doc && screen === 'document' && (
              <>
                <button
                  className="settings-button"
                  disabled={!!load || saving}
                  onClick={() => request(doc.bom.parent_part_number, true)}
                >
                  <RefreshCw size={15} /> Reload
                </button>
                {canEdit &&
                  !bulk &&
                  doc.bom.review_queue_available &&
                  (canSave || doc.saveDescription || saving) && (
                    <label className="bom-save-description">
                      <span>
                        Save description <small>(optional)</small>
                      </span>
                      <input
                        ref={descriptionField}
                        value={doc.saveDescription ?? ''}
                        maxLength={2000}
                        disabled={saving}
                        onChange={(e) => setDoc({ ...doc, saveDescription: e.target.value })}
                      />
                    </label>
                  )}
                {canEdit && !bulk && (
                  <div className="bom-submission-actions">
                    <button
                      className={
                        showReviewShortcut && !doc.dirty
                          ? 'settings-button bom-save'
                          : 'workspace-primary bom-save'
                      }
                      disabled={!canSave}
                      onClick={() => void save()}
                    >
                      <Save size={16} />
                      {saving ? 'Saving…' : 'Save Preliminary'}
                    </button>
                    {showReviewShortcut && (
                      <button
                        type="button"
                        className="workspace-primary bom-save"
                        disabled={!editable || doc.dirty}
                        title={
                          doc.dirty
                            ? 'Save the Preliminary before review.'
                            : 'Open the saved submission or review this Preliminary for ECNs.'
                        }
                        onClick={() => selectTask('release')}
                      >
                        <ClipboardCheck size={16} aria-hidden /> Review &amp; submit…
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        }
      />
      <section className="engineering-bom" ref={outer}>
        {parked
          .filter((number) => screen === 'catalog' || number !== doc?.bom.parent_part_number)
          .map((number) => (
            <div key={number} role="status" className="bom-message">
              Unsaved changes to {number} are still open. Save them before closing Companion.
              <button
                type="button"
                className="bom-link"
                disabled={saving || !!load}
                onClick={() => request(number)}
              >
                Resume {number}
              </button>
            </div>
          ))}
        <div className="bom-toolbar">
          {load && (
            <div className="bom-message" role="status">
              Opening {load.part}…{' '}
              <button className="bom-link" onClick={() => setLoad(null)}>
                Cancel
              </button>
            </div>
          )}
        </div>
        {pending && (
          <div role="alert" className="bom-confirm">
            <span>
              Save changes to <strong>{doc?.bom.parent_part_number}</strong> before{' '}
              {pending.part === doc?.bom.parent_part_number
                ? 'reloading'
                : 'opening ' + pending.part}
              ?
            </span>
            <button
              className="settings-button"
              disabled={saving}
              onClick={() => {
                setPending(null);
                setScreen('document');
              }}
            >
              Keep editing
            </button>
            <button
              className="settings-button"
              disabled={saving}
              onClick={() => {
                if (doc) {
                  docs.current.set(doc.bom.parent_part_number, {
                    doc: fromBom(doc.bom),
                    undo: [],
                    task: editorTask,
                  });
                  setParked((list) =>
                    list.filter((number) => number !== doc.bom.parent_part_number),
                  );
                }
                if (pending.remember) onNavigateWithin();
                setLoad(pending);
                setPending(null);
              }}
            >
              Discard and open
            </button>
            <button
              className="workspace-primary"
              disabled={!canSave}
              onClick={() => void save(pending)}
            >
              Save and open
            </button>
          </div>
        )}
        {failure && (
          <div role="alert" className="bom-message bom-error">
            {failure.text}
            {failure.retry && (
              <button className="bom-link" onClick={() => request(failure.retry!.part, true)}>
                Retry
              </button>
            )}
          </div>
        )}
        {bulk && screen === 'catalog' && (
          <div className="bom-bulk-home">
            <BomTasks current={bulkTask} bulk onSelect={selectTask} />
            {bulkTask === 'replace' && (
              <StageReplacement
                owner={owner}
                authority={authority}
                editable={canEdit}
                dirty={!!doc?.dirty}
                onStaged={() => setCatalogEpoch((n) => n + 1)}
              />
            )}
            {bulkTask === 'changes' && (
              <ChangeSets
                authority={authority}
                onOpenProposals={onOpenProposals}
                dirty={!!doc?.dirty}
                onRefresh={() => setCatalogEpoch((n) => n + 1)}
                epoch={catalogEpoch}
                canApprove={canApprove}
                onChanged={() => setCatalogEpoch((n) => n + 1)}
              />
            )}
            {bulkTask === 'import' && (
              <h2 className="bom-task-title">Choose the BOM to import into</h2>
            )}
          </div>
        )}
        <div
          hidden={screen !== 'catalog' || (bulk && bulkTask !== 'import')}
          className="bom-catalog-page"
        >
          <EngineeringBomCatalog
            owner={owner}
            authority={authority}
            active={active && screen === 'catalog' && (!bulk || bulkTask === 'import')}
            canDuplicate={canEdit && !bulk}
            canAssignType={hasPermission(owner, permissions, 'assign_part_types')}
            revision={catalogEpoch}
            navigation={catalogNav}
            onOpen={request}
            parentRequest={
              !bulk &&
              screen === 'catalog' &&
              active && (
                <EngineeringBomDraftList authority={authority} owner={owner} onOpen={request} />
              )
            }
          />
        </div>
        {doc && screen === 'document' ? (
          <>
            {active && canEdit && !bulk && copying && (
              <AssemblyCopyDialog
                owner={owner}
                authority={authority}
                canAssignType={hasPermission(owner, permissions, 'assign_part_types')}
                initialPart={doc.bom.parent_part_number}
                onClose={() => setCopying(false)}
              />
            )}
            {editingDescription && (
              <DuplicateBomDialog
                authority={authority}
                partNumber={doc.bom.parent_part_number}
                editDescription
                onClose={() => setEditingDescription(false)}
                onOpen={(part) => {
                  setEditingDescription(false);
                  request(part, true);
                }}
              />
            )}
            <header className="bom-head">
              <div>
                <h2>
                  {doc.bom.new_design ? (
                    doc.bom.parent_part_number
                  ) : (
                    <PartNumberLink partNumber={doc.bom.parent_part_number} />
                  )}{' '}
                  <span>{doc.bom.description}</span>
                  {doc.bom.new_design && canEdit && (
                    <button
                      type="button"
                      className="bom-link"
                      disabled={doc.dirty || saving || awaitingCapture}
                      onClick={() => setEditingDescription(true)}
                    >
                      Edit description
                    </button>
                  )}
                </h2>
                <div className="bom-caption">
                  <BomPartType
                    part={doc.bom.parent_part_number}
                    type={doc.bom.part_category}
                    inventoryPart={!doc.bom.new_design}
                  />
                  <span>pc/MRP revision {doc.bom.source_revision || 'unspecified'}</span>
                  <span>
                    {doc.bom.new_design
                      ? 'New assembly · awaiting pc/MRP release'
                      : canEdit
                        ? 'Production uses the pc/MRP BOM'
                        : 'View access · Production uses the pc/MRP BOM'}
                  </span>
                  {doc.bom.draft && (
                    <span>
                      {revisionName(doc.bom.draft.revision_label)} ·{' '}
                      {new Date(doc.bom.draft.saved_at).toLocaleString()}
                    </span>
                  )}
                  <span>
                    {doc.rows.length} direct {doc.rows.length === 1 ? 'component' : 'components'}
                  </span>
                </div>
              </div>
              <div className="bom-level-actions">
                <span className="bom-state" role="status">
                  {doc.dirty
                    ? 'Unsaved changes'
                    : saved ||
                      (doc.bom.draft && !doc.restarted
                        ? doc.bom.draft.revision_label &&
                          !doc.bom.draft.revision_label.includes('.')
                          ? 'Approved revision'
                          : 'Saved Preliminary'
                        : 'pc/MRP BOM')}
                </span>
                {active &&
                  canEdit &&
                  !bulk &&
                  !doc.bom.new_design &&
                  doc.bom.source_lines.length > 0 && (
                    <button
                      type="button"
                      className="settings-button"
                      disabled={doc.dirty || saving || !!load || awaitingCapture}
                      title="Start from the captured pc/MRP BOM"
                      onClick={() => setCopying(true)}
                    >
                      <GitBranch size={15} aria-hidden /> Copy assembly
                    </button>
                  )}
                {active && (task === 'components' || task === 'comments') && (
                  <ExcelExport
                    title="Save the open BOM level with current edits and comments"
                    disabled={!!load || saving}
                    source={doc}
                    bom={{ doc, choices: childVersions, authority, types: assignedTypes }}
                    workbook={() => workingBomWorkbook(doc, assignedTypes)}
                  />
                )}
              </div>
            </header>
            {!!requirements.length && (
              <section
                className="bom-message bom-component-requests"
                aria-label="Component approvals"
              >
                <div>
                  <strong>Before submitting {doc.bom.parent_part_number}</strong>
                  {doc.dirty ? (
                    <span>
                      {' '}
                      You can save this Preliminary now. Save to trace every affected path.
                    </span>
                  ) : (
                    <button
                      className="bom-link"
                      disabled={saving || !!load}
                      onClick={() => request(doc.bom.parent_part_number, true)}
                    >
                      Check component status
                    </button>
                  )}
                  {active && !doc.dirty && !doc.restarted && !load && !saving && (
                    <BomBlockerButton
                      key={doc.bom.parent_part_number + '/' + doc.bom.draft?.revision}
                      bom={doc.bom}
                      authority={authority}
                      onOpen={request}
                      onOpenPart={onOpenComponentPart}
                    />
                  )}
                </div>
                <ul>
                  {requirements.map(({ number, kind, requirement, proposalId }) => (
                    <li key={number}>
                      <span>
                        {requirement === 'capture'
                          ? 'Release verified. Wait for the next pc/MRP refresh to include ' +
                            number +
                            '.'
                          : requirement === 'changed'
                            ? number +
                              ' changed. Enter its number again in Replacement part and confirm its usage.'
                            : kind === 'bom'
                              ? 'Approve BOM ' +
                                number +
                                ' in ECNs. Add components and submit it first if needed.'
                              : 'Approve part ' +
                                number +
                                ' in ECNs. Open it to submit a Preliminary or view its ECN.'}
                      </span>
                      {requirement === 'approval' && kind === 'bom' && (
                        <button
                          type="button"
                          className="bom-link"
                          disabled={!!load || saving}
                          onClick={() => request(number)}
                        >
                          Open {number}
                        </button>
                      )}
                      {active &&
                        !load &&
                        !saving &&
                        requirement === 'approval' &&
                        kind === 'part' &&
                        proposalId &&
                        onOpenComponentPart && (
                          <OpenComponentPart
                            key={doc.bom.parent_part_number + '/' + proposalId}
                            part={number}
                            proposalId={proposalId}
                            authority={authority}
                            onOpen={onOpenComponentPart}
                          />
                        )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {awaitingCapture && (
              <div className="bom-message" role="status">
                Release verified. Waiting for the next pc/MRP capture before editing this BOM.
                <button
                  className="bom-link"
                  onClick={() => request(doc.bom.parent_part_number, true)}
                >
                  Check capture
                </button>
              </div>
            )}
            {canEdit && !awaitingCapture && restartFirstBom && (
              <p className="bom-message" role="status">
                The first BOM was declined. {restartMessage}
              </p>
            )}
            {doc.bom.native_release?.state === 'changed_after_release' && (
              <p className="bom-message">
                pc/MRP changed after the verified release. The current pc/MRP BOM is available for
                comparison.
              </p>
            )}
            {!awaitingCapture && stale && (
              <div className="bom-message bom-error" role="alert">
                The pc/MRP BOM changed after this Preliminary was saved. You are viewing its saved
                lines.
                {canEdit && (
                  <button className="bom-link" onClick={() => setConfirmRestart(true)}>
                    Start from current pc/MRP BOM
                  </button>
                )}
              </div>
            )}
            {confirmRestart && (
              <div className="bom-confirm" role="alert">
                Start a new Preliminary from the current pc/MRP lines? The previous Preliminary
                stays in revision history.
                <button className="settings-button" onClick={() => setConfirmRestart(false)}>
                  Cancel
                </button>
                <button
                  className="workspace-primary"
                  onClick={() => {
                    setDoc({
                      ...doc,
                      rows: editableLines(doc.bom.source_lines),
                      comment: doc.bom.source_comment ?? '',
                      routing: null,
                      commentText: undefined,
                      commentError: undefined,
                      dirty: true,
                      restarted: 'captured',
                      copyOrigins: [],
                    });
                    setSaved('');
                    setConfirmRestart(false);
                    setTableEpoch((n) => n + 1);
                  }}
                >
                  Use current lines
                </button>
              </div>
            )}
            <div className="bom-task-layout">
              <BomTasks current={task} bulk={bulk} onSelect={selectTask} />
              <div className="bom-task-body">
                <div className="bom-comments-workspace" hidden={task !== 'comments'}>
                  <h3 className="bom-task-title">BOM comments</h3>
                  {task === 'comments' && active && (
                    <BomOperationSheet
                      authority={authority}
                      bom={doc.bom}
                      choices={childVersions}
                      dirty={doc.dirty}
                    />
                  )}
                  <NativeBomComments
                    key={'native-comments:' + doc.bom.parent_part_number}
                    source={doc.bom.source_routing}
                    edit={doc.routing}
                    editable={editable}
                    text={doc.commentText}
                    error={doc.commentError}
                    onChange={editRouting}
                    onDiscard={() => editRouting()}
                  />
                  <label className="bom-header-note">
                    Companion revision note
                    <textarea
                      rows={1}
                      maxLength={16384}
                      value={doc.comment}
                      readOnly={!editable}
                      onChange={(e) => editComment(e.target.value)}
                    />
                  </label>
                </div>
                <div className="bom-components-workspace" hidden={task !== 'components'}>
                  <div className="bom-tools">
                    {canEdit && (
                      <BomPartPicker
                        label="Add a component"
                        owner={owner}
                        onAccessLost={onAccessLost}
                        disabled={!editable}
                        onPick={add}
                      />
                    )}
                    {canEdit && (
                      <BomCopy
                        key={doc.bom.parent_part_number}
                        parent={doc.bom.parent_part_number}
                        count={doc.rows.length}
                        owner={owner}
                        onAccessLost={onAccessLost}
                        disabled={!editable}
                        onCopy={(lines, origin) => {
                          if (!editable) return;
                          const replaces = origin.mode === 'replace';
                          let nextRows: EditableLine[];
                          try {
                            nextRows = insertOccurrences(
                              replaces ? [] : doc.rows,
                              replaces ? 0 : doc.rows.length,
                              lines,
                            );
                          } catch (error) {
                            setFailure({ text: message(error) });
                            return;
                          }
                          undo.current = [...undo.current.slice(-39), doc];
                          setDoc({
                            ...doc,
                            rows: nextRows,
                            copyOrigins: replaces ? [origin] : [...doc.copyOrigins, origin],
                            dirty: true,
                          });
                          setFailure(null);
                          setSaved('');
                        }}
                      />
                    )}
                    {canEdit && (
                      <>
                        <button
                          className="settings-button"
                          disabled={!editable}
                          onClick={() => setBatch({})}
                        >
                          Add multiple
                        </button>
                        <button
                          className="settings-button"
                          disabled={!editable || !undo.current.length}
                          onClick={() => {
                            const last = undo.current.at(-1);
                            if (last) {
                              undo.current = undo.current.slice(0, -1);
                              setDoc(last);
                              setSaved('');
                            }
                          }}
                        >
                          <Undo2 size={14} /> Undo
                        </button>
                        <button
                          className="settings-button"
                          disabled={!editable || !doc.rows.length}
                          onClick={() => setRenumberParent(doc.bom.parent_part_number)}
                        >
                          Renumber items
                        </button>
                      </>
                    )}
                  </div>
                  {renumberParent === doc.bom.parent_part_number && editable && (
                    <BomRenumber
                      rows={doc.rows}
                      onClose={() => setRenumberParent('')}
                      onApply={(rows) => {
                        edit(() => rows);
                        setRenumberParent('');
                      }}
                    />
                  )}
                  {batch && editable && (
                    <BomMultiAdd
                      owner={owner}
                      onAccessLost={onAccessLost}
                      parent={doc.bom.parent_part_number}
                      label={
                        batch.line
                          ? batch.after
                            ? 'Insert below selected line'
                            : 'Insert above selected line'
                          : 'Add multiple components'
                      }
                      onClose={() => setBatch(undefined)}
                      onAdd={(parts) => {
                        edit((rows) => {
                          const index = batch.line
                            ? rows.findIndex((row) => row.line_id === batch.line)
                            : rows.length;
                          if (index < 0) return rows;
                          const at = index + (batch.line && batch.after ? 1 : 0);
                          return insertOccurrences(rows, at, parts.map(newOccurrence));
                        });
                        setBatch(undefined);
                      }}
                    />
                  )}
                  {invalid && (
                    <p role="alert" className="bom-error">
                      <button
                        type="button"
                        className="bom-link"
                        onClick={() => {
                          const entry = visibleLines(
                            doc.bom.parent_part_number,
                            doc.rows,
                            new Set(),
                            new Map(),
                          )[invalid.ordinal - 1];
                          setSelected(entry);
                          focusLine.current?.(
                            entry.key,
                            invalid.field === 'quantity' ? 'quantity' : undefined,
                          );
                        }}
                      >
                        Check line {invalid.ordinal} · {invalid.line.part_number}
                      </button>{' '}
                      {invalid.field === 'quantity'
                        ? 'Enter a valid quantity. Very small amounts can round to zero.'
                        : 'The effective start date must be on or before the end date.'}
                    </p>
                  )}
                  {canEdit && !bulk && !saving && !load && (
                    <BomUsageReview
                      parent={doc.bom.parent_part_number}
                      rows={doc.rows}
                      onInspect={(entry) => {
                        setSelected(entry);
                        focusLine.current?.(entry.key);
                      }}
                      onExplain={
                        doc.bom.review_queue_available && canSave
                          ? () => descriptionField.current?.focus()
                          : undefined
                      }
                    />
                  )}
                  {!!doc.rows.length && (
                    <p className="bom-line-help">
                      Select a line for instructions and dates.
                      {editable &&
                        ' Use Replace to change a part. Drag its handle or focus the handle and press Alt + ↑ or ↓ to reorder.'}
                    </p>
                  )}
                  <div className="bom-document-grid">
                    <EngineeringBomTable
                      navigation={tableNav}
                      focusLine={focusLine}
                      active={active && task === 'components'}
                      onBranchChoices={setChildVersions}
                      initial={tablePoint}
                      selectedKey={detail?.key}
                      onInspect={(entry) => setSelected(detail?.key === entry.key ? null : entry)}
                      onCloseBranch={(prefix) =>
                        setSelected((current) =>
                          current?.key.startsWith(prefix + '/') ? null : current,
                        )
                      }
                      key={tableEpoch}
                      bom={doc.bom}
                      rows={doc.rows}
                      authority={authority}
                      editable={mayEditBom && !stale}
                      busy={saving || !!load}
                      owner={owner}
                      onReplace={(line) =>
                        edit((rows) =>
                          rows.map((old) => (old.line_id === line.line_id ? line : old)),
                        )
                      }
                      onMoveTo={(id, index) =>
                        edit((rows) =>
                          moveOccurrenceTo(
                            rows,
                            rows.findIndex((line) => line.line_id === id),
                            index,
                          ),
                        )
                      }
                      onQuantity={(id, value) =>
                        edit((rows) =>
                          rows.map((row) =>
                            row.line_id === id ? { ...row, quantity: value } : row,
                          ),
                        )
                      }
                      onRemove={(id) => edit((rows) => rows.filter((row) => row.line_id !== id))}
                      onOpen={request}
                      onOpenPart={onOpenComponentPart}
                    />
                    {detail && (
                      <EngineeringBomDetails
                        production={
                          task === 'components' &&
                          active && (
                            <BomOccurrencePanel
                              bom={doc.bom}
                              authority={authority}
                              owner={owner}
                              entry={detail}
                              choices={childVersions}
                              dirty={doc.dirty}
                              canEdit={editable}
                            />
                          )
                        }
                        active={active}
                        key={JSON.stringify([detail.key, detail.line.part_number])}
                        entry={detail}
                        authority={authority}
                        owner={owner}
                        editable={editable && selectedIndex >= 0}
                        index={selectedIndex}
                        count={doc.rows.length}
                        onClose={() => {
                          setSelected(null);
                          focusLine.current?.(detail.key);
                        }}
                        onOpen={request}
                        onOpenPart={onOpenComponentPart}
                        onChange={(line) =>
                          edit((rows) =>
                            rows.map((row) => (row.line_id === line.line_id ? line : row)),
                          )
                        }
                        onMove={(direction) =>
                          edit((rows) => moveOccurrence(rows, selectedIndex, direction))
                        }
                        onInsert={(after) => setBatch({ line: detail.line.line_id, after })}
                        onDuplicate={() =>
                          edit((rows) =>
                            insertOccurrences(rows, selectedIndex + 1, [
                              {
                                ...detail.line,
                                savedStockUnit: undefined,
                                line_id: crypto.randomUUID(),
                              },
                            ]),
                          )
                        }
                      />
                    )}
                  </div>
                </div>
                {isAnalysisTask(task) && (
                  <EngineeringBomAnalysis
                    mode={task}
                    excel={{ doc, choices: childVersions, authority, types: assignedTypes }}
                    key={task}
                    branchChoices={childVersions}
                    active={active}
                    authority={authority}
                    bom={analysisBasis(doc.bom, doc.restarted)}
                    lines={validLines}
                    onReveal={async (report, hit, signal) => {
                      const grid = tableNav.current?.();
                      if (!grid) throw new Error('Open Components and try the search again.');
                      const { entry, ...view } = await revealBomLine(
                        doc.bom,
                        doc.rows,
                        grid,
                        childVersions,
                        report,
                        hit,
                        (part, taskSignal) => openBom(authority, part, taskSignal),
                        signal,
                      );
                      if (signal.aborted) return;
                      selectTask('components');
                      setTablePoint({
                        ...view,
                        top: 0,
                        left: 0,
                        atEnd: false,
                        measurements: [],
                        focusKey: entry.key,
                      });
                      setTableEpoch((epoch) => epoch + 1);
                      setSelected(entry);
                    }}
                    onOpenParent={(part) => {
                      if (part === doc.bom.parent_part_number) selectTask('components');
                      else request(part);
                    }}
                    headerComment={doc.comment}
                    nativeComments={shownNativeComments}
                  />
                )}

                <EngineeringBomWorkflow
                  task={task}
                  onVariant={() => selectTask('scope')}
                  key={doc.bom.parent_part_number}
                  authority={authority}
                  owner={owner}
                  bom={doc.bom}
                  lines={validLines}
                  dirty={doc.dirty}
                  editable={task === 'identities' ? editable : mayEditBom && !saving && !load}
                  selected={detail}
                  headerComment={doc.comment}
                  nativeComments={sourceNativeComments && shownNativeComments}
                  onOpen={request}
                  onRefresh={() => request(doc.bom.parent_part_number, true)}
                  onOpenProposals={onOpenProposals}
                  onStageLines={(rows) => edit(() => rows)}
                  onStageComment={editComment}
                  onMerge={async (
                    rows,
                    comment,
                    sourceFingerprint,
                    expectedRevision,
                    nativeComments,
                  ) => {
                    if (!mayEditBom || !doc || saving || saveTask.current) return;
                    const task = new AbortController();
                    saveTask.current = task;
                    setSaving(true);
                    try {
                      const current = await openBom(
                        authority,
                        doc.bom.parent_part_number,
                        task.signal,
                      );
                      if (task.signal.aborted) return;
                      if (current.native_release?.state === 'awaiting_capture')
                        throw new Error(
                          'Release verified. Wait for the next pc/MRP capture before merging.',
                        );
                      if (needsFirstBomRestart(current)) throw new Error(restartMessage);
                      if (
                        current.source_fingerprint !== sourceFingerprint ||
                        (current.draft?.revision ?? 0) !== expectedRevision
                      )
                        throw new Error(
                          'The BOM changed again. Compare the latest changes before merging.',
                        );
                      undo.current = [...undo.current.slice(-39), doc];
                      const merged = mergeOccurrenceDetails(
                        rows,
                        doc.rows,
                        current.draft?.lines ?? current.source_lines,
                      );
                      setDoc({
                        bom: current,
                        rows: merged,
                        comment,
                        saveDescription: doc.saveDescription,
                        routing:
                          nativeComments && current.source_routing
                            ? proposeComments(current.source_routing, nativeComments)
                            : (current.draft?.routing_edit ?? null),
                        copyOrigins: doc.copyOrigins,
                        restarted: 'merged',
                        dirty: true,
                      });
                      setFailure(null);
                      setSaved('');
                    } catch (e) {
                      if (!task.signal.aborted) setFailure({ text: message(e) });
                    } finally {
                      if (!task.signal.aborted) {
                        saveTask.current = null;
                        setSaving(false);
                      }
                    }
                  }}
                />
              </div>
            </div>
          </>
        ) : (
          screen === 'document' &&
          !load &&
          !failure && (
            <p className="bom-empty">
              Choose the assembly to see its bill of materials (BOM).
              {canEdit && !bulk && ' To propose changes, save a draft with Save Preliminary.'}
            </p>
          )
        )}
      </section>
    </>
  );
}

export default function EngineeringBomEditor({
  session,
  commands,
  active,
  ...workspaceProps
}: Props) {
  const owner = useBomOwner(session);
  const [last, setLast] = useState(owner);
  if (owner && last !== owner) setLast(owner);
  const current = owner ?? last;
  const workspace = (
    <>
      {!owner && (
        <p role="status" className="p-6 text-steel">
          Connect to the shared Companion service to open the BOM Editor.
        </p>
      )}
      {current && (
        <div className={owner ? 'min-h-0 flex-1 flex flex-col' : 'hidden'}>
          <Workspace
            key={JSON.stringify(current)}
            owner={current}
            {...workspaceProps}
            active={active && !!owner}
            onAccessLost={session.denyAccess}
          />
        </div>
      )}
    </>
  );
  return current && commands ? (
    <BomPartTypes
      key={JSON.stringify(current.context)}
      inventory={session}
      commands={commands}
      active={active && !!owner}
    >
      {workspace}
    </BomPartTypes>
  ) : (
    workspace
  );
}
