import { useEffect, useRef, useState } from 'react';
import { useSessionWork } from './sessionWork';
import { ArrowLeft, ArrowRight, FileStack, Save } from 'lucide-react';
import { LookupDialog } from './LookupDialog';
import { BomPartPicker } from './BomPartPicker';
import { BomNumberInUse, changeBomWorkspace, readBomWorkspace } from './engineeringWorkspaceClient';
import type { LookupOwner } from './inventoryLookup';
import type { CopyPage, CopySource, SavedCopy } from './generated/types.gen';
import {
  changeLine,
  confirmCopyReceipt,
  copyTree,
  draftFor,
  numberBranch,
  planDraft,
} from './assemblyCopy';
import { CopyReview, CopyStatus } from './AssemblyCopyReview';
import { CopyPlanPreview } from './CopyPlanPreview';
import type { CopyStart } from './DirectCopyPreview';
import { practiceStatus } from './assemblyCopyPractice';
import { CopyComponents, CopyNumbers } from './AssemblyCopyComponents';
import './assemblyCopy.css';

type Props = {
  owner: LookupOwner;
  authority: Parameters<typeof readBomWorkspace>[0];
  canAssignType: boolean;
  initialPart?: string;
  start?: CopyStart;
  onClose: () => void;
};
type Target = { part: string; plan?: CopyStart } | { proposalId: string };
type Opened = {
  source: CopySource;
  saved?: SavedCopy;
  stale?: boolean;
  conflicts?: string[];
  seed?: CopyStart;
};
const message = (e: unknown) =>
  e instanceof Error ? e.message : 'Could not confirm this assembly copy.';
const pageSize = 25;

function CopyLibrary({
  owner,
  authority,
  open,
}: Pick<Props, 'owner' | 'authority'> & { open: (next: Target) => void }) {
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<CopyPage>();
  const [error, setError] = useState('');
  function changePage(next: number) {
    setError('');
    setPage(undefined);
    setOffset(next);
  }
  useEffect(() => {
    const task = new AbortController();
    const timer = window.setTimeout(
      () => {
        void readBomWorkspace(
          authority,
          { action: 'assembly_copies', query: query.trim(), offset, limit: pageSize },
          task.signal,
        )
          .then((result) => {
            if (!task.signal.aborted) {
              if (offset && offset >= result.total) {
                setOffset(Math.floor(Math.max(0, result.total - 1) / pageSize) * pageSize);
                return;
              }
              setError('');
              setPage(result);
            }
          })
          .catch((e: unknown) => {
            if (!task.signal.aborted) setError(message(e));
          });
      },
      query ? 200 : 0,
    );
    return () => {
      window.clearTimeout(timer);
      task.abort();
    };
  }, [authority, query, offset]);
  return (
    <div className="ac-library">
      <section className="ac-start">
        <div>
          <h3>Start from pc/MRP</h3>
          <p>
            Enter an assembly or serial and press Enter, or search for a captured BOM. Then choose a
            reusable design or one eligible serial. The original stays unchanged.
          </p>
        </div>
        <BomPartPicker
          label="Source assembly or serial"
          owner={owner}
          onAccessLost={authority.onAccessLost}
          onPick={(row) => open({ part: row.partno })}
          onExactNumber={(part) => open({ part })}
        />
      </section>
      <div className="ac-library-head">
        <h3>
          <FileStack size={18} /> Saved copies
        </h3>
        <input
          type="search"
          placeholder="Number, source or description"
          aria-label="Find a saved copy"
          maxLength={256}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            changePage(0);
          }}
        />
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !page ? (
        <p role="status">Loading saved copies…</p>
      ) : page.total === 0 ? (
        <p className="ac-empty">
          {query ? 'No matching copies.' : 'Saved drafts and their ECNs will appear here.'}
        </p>
      ) : (
        <div className="ac-saved">
          {page.rows.map((item) => (
            <button
              key={item.proposal_id}
              type="button"
              aria-label={'Open copy ' + item.root_part_number}
              onClick={() => open({ proposalId: item.proposal_id })}
            >
              <span>
                <strong>{item.root_part_number}</strong> · {item.description}
                <small>
                  {item.mode === 'serial'
                    ? 'Serial ' + item.serial_number
                    : 'Reusable design from ' + item.source_part_number}{' '}
                  · {item.branch_count} {item.branch_count === 1 ? 'assembly' : 'assemblies'} ·{' '}
                  {item.saved_by}
                </small>
              </span>
              <span>
                {item.status === 'approved' ? 'Approved in Companion' : item.status} · v
                {item.revision}
                {item.delivery && <small>{practiceStatus[item.delivery.status]}</small>}
              </span>
              <ArrowRight size={15} />
            </button>
          ))}
        </div>
      )}
      {page && page.total > pageSize && (
        <div className="ac-paging">
          <button disabled={!offset} onClick={() => changePage(offset - pageSize)}>
            Previous
          </button>
          <span>
            {offset + 1}–{offset + page.rows.length} of {page.total}
          </span>
          <button
            disabled={offset + pageSize >= page.total}
            onClick={() => changePage(offset + pageSize)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}

export default function AssemblyCopyDialog(props: Props) {
  const [target, setTarget] = useState<Target | null>(
    props.start
      ? { part: props.start.source, plan: props.start }
      : props.initialPart
        ? { part: props.initialPart }
        : null,
  );
  const [opened, setOpened] = useState<Opened>();
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  useSessionWork('bom-editor', dirty ? 'draft' : null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const { authority, onClose } = props;
  function open(next: Target | null) {
    setDirty(false);
    setOpened(undefined);
    setError('');
    setTarget(next);
    setBusy(false);
  }
  useEffect(() => {
    // Keep revision, content hash and visible fields together until an explicit reopen.
    if (!target || opened) return;
    const request = new AbortController();
    async function load(selection: Target) {
      if ('part' in selection) {
        const source = await readBomWorkspace(
          authority,
          { action: 'copy_source', source_part_number: selection.part },
          request.signal,
        );
        if (source.assemblies[0]?.part_number !== selection.part)
          throw new Error('Open a current assembly with a captured BOM.');
        copyTree(source);
        const seed = selection.plan;
        const root = source.assemblies[0];
        if (
          seed &&
          (seed.revision !== root.revision ||
            seed.marked.some((mark) => {
              const current = root.lines[mark.position - 1];
              return (
                !current?.has_children ||
                current.line_id !== mark.id ||
                current.part_number !== mark.part
              );
            }))
        )
          throw new Error(
            'The selected placements changed. Reopen Duplicate BOM and check them again.',
          );
        return { source, seed };
      }
      const result = await readBomWorkspace(
        authority,
        { action: 'copy_detail', proposal_id: selection.proposalId },
        request.signal,
      );
      if (result.proposal.proposal_id !== selection.proposalId)
        throw new Error('Reopen this copy from the list.');
      copyTree(result.proposal.source);
      draftFor(result.proposal.source, result.proposal);
      return {
        source: result.proposal.source,
        saved: result.proposal,
        stale: result.source_changed,
        conflicts: result.conflicts,
      };
    }
    void load(target)
      .then((value) => {
        if (!request.signal.aborted) {
          if ('seed' in value && value.seed) setDirty(true);
          setOpened(value);
        }
      })
      .catch((e: unknown) => {
        if (!request.signal.aborted) setError(message(e));
      });
    return () => request.abort();
  }, [target, authority, opened]);
  function close() {
    if (busy) return;
    if (dirty) setLeaving(true);
    else onClose();
  }
  return (
    <LookupDialog title="Copy assembly" closeLabel="Close assembly copy" onClose={close}>
      <div className="ac-dialog">
        {leaving && (
          <div className="ac-leave" role="alert">
            <p>Close without saving these edits? Any earlier saved draft will stay available.</p>
            <button onClick={() => setLeaving(false)}>Keep editing</button>
            <button onClick={onClose}>Discard unsaved edits</button>
          </div>
        )}
        {!target ? (
          <CopyLibrary {...props} open={open} />
        ) : error ? (
          <div className="ac-library">
            <p role="alert">{error}</p>
            <div className="ac-paging">
              <button onClick={() => open(null)}>Back to copies</button>
              <button onClick={() => open({ ...target })}>Retry</button>
            </div>
          </div>
        ) : !opened ? (
          <p role="status">Opening assembly copy…</p>
        ) : (
          <Editor
            {...props}
            {...opened}
            dirty={dirty}
            busy={busy || leaving}
            setBusy={setBusy}
            setDirty={setDirty}
            open={open}
          />
        )}
      </div>
    </LookupDialog>
  );
}

function Editor({
  authority,
  owner,
  canAssignType,
  source: initial,
  seed,
  saved,
  stale,
  conflicts,
  dirty,
  busy,
  setBusy,
  setDirty,
  open,
}: Props &
  Opened & {
    dirty: boolean;
    busy: boolean;
    setBusy: (value: boolean) => void;
    setDirty: (value: boolean) => void;
    open: (target: Target | null) => void;
  }) {
  const [source, setSource] = useState(initial);
  const [draft, setDraft] = useState(() => {
    const original = draftFor(initial, saved);
    return seed
      ? numberBranch(original, copyTree(initial).root, {
          new_part_number: seed.number,
          description: seed.description || initial.assemblies[0].description,
        })
      : original;
  });
  const [marked, setMarked] = useState(seed?.marked ?? []);
  const [checking, setChecking] = useState(false);
  const [taken, setTaken] = useState(conflicts ?? []);
  const [step, setStep] = useState(saved ? 2 : 0);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState<'discard' | 'rebuild'>();
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  const tree = copyTree(source);
  const root = source.assemblies[0];
  const plan = planDraft(tree, draft);
  const remaining = marked.filter(({ id }) => !plan.affected.has(JSON.stringify([id])));
  const pending = saved && saved.status !== 'preliminary';
  const changed = stale && initial === source;
  const locked = busy || checking || !!pending || !!changed;
  const collisions = plan.branches
    .map((b) => b.new_part_number.trim().toUpperCase())
    .filter((n) => taken.includes(n));
  const canSave = !!plan.command && !locked && dirty && !collisions.length && !remaining.length;
  function update(next: typeof draft) {
    if (locked) return;
    setDraft(next);
    setError('');
    setDirty(true);
  }
  function go(next: number) {
    setError('');
    setConfirm(undefined);
    setStep(next);
  }
  async function perform(action: 'save' | 'submit' | 'discard' | 'rebuild') {
    if (busy || task.current || (action === 'save' && !canSave)) return;
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    setError('');
    try {
      if (action === 'rebuild' && saved) {
        const latest = await readBomWorkspace(
          authority,
          { action: 'copy_source', source_part_number: root.part_number },
          controller.signal,
        );
        if (
          latest.assemblies[0]?.part_number !== root.part_number ||
          (saved.mode === 'serial' && !latest.serial_eligible)
        )
          throw new Error('The captured root changed. Reopen the assembly.');
        const previous = saved.branches.find((b) => !b.occurrence_path.length)!;
        const clean = numberBranch(
          {
            ...draftFor(latest),
            mode: saved.mode,
            revision: saved.revision,
            proposalId: saved.proposal_id,
          },
          copyTree(latest).root,
          {
            new_part_number: previous.new_part_number,
            description: previous.description,
            part_type: previous.part_type,
          },
        );
        setSource(latest);
        setDraft(clean);
        setDirty(true);
        go(0);
        return;
      }
      const basis = saved && {
        proposal_id: saved.proposal_id,
        expected_revision: saved.revision,
        reason: reason.trim(),
      };
      const command =
        action === 'save'
          ? plan.command
          : !basis || !saved || !basis.reason
            ? null
            : action === 'discard'
              ? { action: 'discard_copy' as const, ...basis }
              : { action: 'submit_copy' as const, ...basis, content_hash: saved.content_hash };
      if (!command) return;
      const result = await changeBomWorkspace(authority, command, controller.signal);
      controller.signal.throwIfAborted();
      const status =
        action === 'save' ? 'preliminary' : action === 'discard' ? 'discarded' : 'submitted';
      const proposalId = confirmCopyReceipt(result, {
        proposalId: saved?.proposal_id,
        status,
        revision: draft.revision + (action === 'save' ? 1 : 0),
        parents:
          command.action === 'save_copy'
            ? command.branches.map((b) => b.new_part_number).reverse()
            : saved!.branches.map((b) => b.new_part_number),
      });
      open(action === 'discard' ? null : { proposalId });
    } catch (e) {
      if (e instanceof BomNumberInUse && plan.command && !controller.signal.aborted) {
        const check = await readBomWorkspace(
          authority,
          {
            action: 'copy_numbers',
            proposal_id: saved?.proposal_id,
            numbers: plan.command.branches.map((b) => b.new_part_number),
          },
          controller.signal,
        ).catch(() => undefined);
        if (!controller.signal.aborted && check?.conflicts?.length) {
          setTaken(check.conflicts);
          go(1);
          return;
        }
      }
      if (!controller.signal.aborted) setError(message(e));
    } finally {
      if (!controller.signal.aborted) {
        task.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <>
      <div className="ac-context">
        <div>
          <strong>{root.part_number}</strong> · {root.description}
          <small>
            Model <b>{root.model || 'unrecorded'}</b> · Revision{' '}
            <b>{root.revision || 'unrecorded'}</b> · {source.occurrence_count}{' '}
            {source.occurrence_count === 1 ? 'occurrence' : 'occurrences'}
          </small>
        </div>
        {source.serial_eligible ? (
          <fieldset disabled={busy || checking || !!saved}>
            <legend className="sr-only">Copy scope</legend>
            <label>
              <input
                type="radio"
                name="copy-scope"
                checked={draft.mode === 'design'}
                onChange={() => update({ ...draft, mode: 'design' })}
              />
              Reusable design
            </label>
            <label>
              <input
                type="radio"
                name="copy-scope"
                checked={draft.mode === 'serial'}
                onChange={() => update({ ...draft, mode: 'serial' })}
              />
              Only {root.part_number}
            </label>
          </fieldset>
        ) : (
          <small>Reusable design · No serial link</small>
        )}
      </div>
      {!pending && (
        <div className="ac-steps">
          {['Components', 'New assemblies', 'Review'].map((name, i) => (
            <button
              key={name}
              disabled={
                locked ||
                (i > 0 && !!remaining.length) ||
                (i === 1 && !!plan.componentProblem) ||
                (i === 2 && !plan.command)
              }
              aria-current={step === i ? 'step' : undefined}
              onClick={() => go(i)}
            >
              {i + 1}. {name}
              {i === 1 ? ' (' + plan.branches.length + ')' : ''}
            </button>
          ))}
          <span>{dirty ? 'Unsaved edits' : saved ? 'Draft v' + saved.revision : 'New copy'}</span>
        </div>
      )}
      {saved && <CopyStatus proposal={saved} />}
      {step < 2 && (
        <CopyPlanPreview
          tree={tree}
          draft={draft}
          plan={plan}
          authority={changed ? undefined : authority}
          compact
        />
      )}
      {step === 0 && remaining.length > 0 && (
        <div className="cp-marked">
          <span role="status">
            Edit a component inside{' '}
            {remaining.map((m) => m.part + ' at position ' + m.position).join(', ')} to copy the
            marked {remaining.length === 1 ? 'branch' : 'branches'}.
          </span>
          <button type="button" disabled={locked} onClick={() => setMarked([])}>
            Keep unedited branches shared
          </button>
        </div>
      )}
      {changed && (
        <p className="ac-warning" role="alert">
          The source or a replacement changed.{' '}
          {pending
            ? saved.status === 'approved'
              ? 'This is the approved version.'
              : 'This is the submitted version.'
            : 'Review the saved copy before rebuilding from the current BOM.'}
        </p>
      )}
      {collisions.length > 0 && (
        <p role="alert">
          {collisions.join(', ')} already in use.{' '}
          {pending
            ? saved.status === 'approved'
              ? 'Check the approved copy in ECNs.'
              : 'Return this copy for changes in ECNs.'
            : 'Enter a different number in New assemblies.'}
        </p>
      )}
      {step === 0 ? (
        <CopyComponents
          tree={tree}
          marked={marked}
          owner={owner}
          authority={authority}
          draft={draft}
          plan={plan}
          disabled={locked}
          onChecking={setChecking}
          onEdit={(row, edit) => update(changeLine(draft, row, edit))}
        />
      ) : (
        <div className="ac-scroll" key={step}>
          {step === 1 ? (
            <CopyNumbers
              plan={plan}
              canAssignType={canAssignType}
              disabled={locked}
              conflicts={collisions}
              onChange={(node, fields) => update(numberBranch(draft, node, fields))}
            />
          ) : (
            <CopyReview
              tree={tree}
              draft={draft}
              plan={plan}
              authority={changed ? undefined : authority}
            />
          )}
        </div>
      )}
      {error ? (
        <p className="ac-warning" role="alert">
          {error}
        </p>
      ) : (
        !locked &&
        plan.problems.length > 0 &&
        (step !== 0 || !!plan.componentProblem) && (
          <p className="ac-hint" role="status">
            {plan.problems[0]}
          </p>
        )
      )}
      {confirm ? (
        <div className="ac-leave">
          {confirm === 'discard' ? (
            <label>
              Reason for discarding
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} />
            </label>
          ) : (
            <p>
              Keep the root number and description, then choose all changes again on the current
              source. The saved version stays intact until you save.
            </p>
          )}
          <button disabled={busy} onClick={() => setConfirm(undefined)}>
            Cancel
          </button>
          <button
            disabled={busy || (confirm === 'discard' && !reason.trim())}
            onClick={() => void perform(confirm)}
          >
            {confirm === 'discard' ? 'Confirm discard' : 'Rebuild copy'}
          </button>
        </div>
      ) : (
        <footer className="ac-actions">
          {!dirty && (
            <button className="ac-list" disabled={busy || checking} onClick={() => open(null)}>
              <ArrowLeft size={15} /> Saved copies
            </button>
          )}
          {!pending && (
            <>
              {step > 0 && (
                <button disabled={locked} onClick={() => go(step - 1)}>
                  Back
                </button>
              )}
              {saved && !dirty && (
                <button
                  disabled={busy || checking}
                  onClick={() => {
                    setReason('');
                    setConfirm('discard');
                  }}
                >
                  Discard draft
                </button>
              )}
              {changed && (
                <button disabled={busy} onClick={() => setConfirm('rebuild')}>
                  Use current source
                </button>
              )}
              {step === 2 && saved && !dirty && !changed && (
                <>
                  <label>
                    Reason for this copy
                    <input
                      value={reason}
                      maxLength={2000}
                      onChange={(e) => setReason(e.target.value)}
                      disabled={busy}
                    />
                  </label>
                  <button
                    className="workspace-primary"
                    disabled={busy || !reason.trim() || !!collisions.length}
                    onClick={() => void perform('submit')}
                  >
                    Submit one ECN
                  </button>
                </>
              )}
              {dirty && (
                <button
                  className={step === 2 ? 'workspace-primary' : ''}
                  disabled={!canSave}
                  onClick={() => void perform('save')}
                >
                  <Save size={15} /> Save draft
                </button>
              )}
              {step < 2 && (
                <button
                  className="workspace-primary"
                  disabled={
                    locked ||
                    !!remaining.length ||
                    !!plan.componentProblem ||
                    (step === 1 && !plan.command)
                  }
                  onClick={() => go(step + 1)}
                >
                  {step === 0 ? 'Number assemblies' : 'Review copy'} <ArrowRight size={15} />
                </button>
              )}
            </>
          )}
        </footer>
      )}
    </>
  );
}
