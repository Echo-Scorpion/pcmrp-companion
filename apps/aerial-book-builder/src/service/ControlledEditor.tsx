import { DocumentInput } from './controlledMedia/DocumentInput';
import { FolderField } from './documentFiling/FolderField';
import { nextDocumentNumber, typeForApproval } from './documentFiling/filing';
import { useDocumentTypes } from './documentFiling/useDocumentTypes';
import { usePageBack } from './documentFiling/workspaceBack';
import { SharedTagField } from './sharedTags/SharedTagField';
import { useTagSettings } from './sharedTags/useTagSettings';
import { lazy, Suspense, useMemo, useRef, useState, useLayoutEffect, type FormEvent } from 'react';
import { CheckCheck, FileCheck2, ListChecks } from 'lucide-react';
import {
  ControlledProblem,
  encodeChunk,
  prepareIntake,
  verifyOutput,
  type Intake,
  type Original,
} from './controlledClient';
import {
  cleanScope,
  designProblem,
  needsSourceVersion,
  normalizeField,
  reference,
  scopeProblem,
  sourceProblem,
  sourceText,
} from './controlledModel';
import { ScopeFacts, ScopeInputs } from './ControlledFacts';
import { draftFor } from './controlledBatch/draft';
import type { LinkedCopy } from './controlledIntake/linkedFile';
import { OriginalPreview } from './ControlledOutput';
import { acceptDocuments, extended, streamed } from './controlledMedia/formats';
import { wordMime } from './procedureManuals/manual';
import { useControlledTask, useControlledLoad } from './useControlledTask';
import { ControlledFieldDesigner } from './ControlledFieldDesigner';
import { FormLayout, TrialForm } from './ControlledAnswers';
import {
  categoryProblem,
  nextLabel,
  organizationFor,
  type LibraryDetail,
} from './controlledLibrary';
import type { ControlledRights } from './ControlledAccess';
import type {
  ControlledDocumentApproval,
  DocumentType,
  ControlledField,
  ControlledReceipt,
  ControlledScope,
} from './generated/types.gen';
const WordDesk = lazy(() => import('./controlledWord/WordDesk'));
const ReviewedWord = lazy(async () => ({
  default: (await import('./controlledWord/WordDesk')).ReviewedWord,
}));

const firstField: ControlledField = { key: 'f1', label: '', required: true, kind: 'text' };

type EditorProps = ControlledRights & {
  basis?: LibraryDetail;
  linkedCopy?: LinkedCopy;
  restore?: boolean;
  startWordEdit?: boolean;
  onDirty?: () => void;
  target?: ControlledScope;
  onClose: () => void;
  onDone: (receipt: ControlledReceipt) => void;
};

export function ControlledEditor({
  client,
  basis,
  linkedCopy,
  target,
  editBom,
  onClose,
  onDone,
  restore = false,
  startWordEdit = false,
  onDirty,
}: EditorProps) {
  const { busy, run, error, setError, cancel } = useControlledTask();
  const tagSettings = useTagSettings();
  const forms = client.system === 'forms';
  const prior = basis?.publication;
  const [suggested] = useState(() => linkedCopy && draftFor(linkedCopy.name));
  const [enteredCode, setCode] = useState(prior?.code || suggested?.code || undefined);
  const choices = useDocumentTypes();
  const [typeId, setTypeId] = useState(
    prior?.document_type?.id ?? prior?.kind ?? suggested?.kind ?? 'drawing',
  );
  const [reviewedType, freeze] = useState<DocumentType>();
  const [label, setLabel] = useState(suggested?.label ?? nextLabel(prior?.latest_label));
  const priorGroup = basis?.definition.organization;
  const [folder, setFolder] = useState(priorGroup?.folder ?? '');
  const [tags, setTags] = useState(priorGroup?.tags?.join(', ') ?? '');
  const [reviewOn, setReviewOn] = useState(priorGroup?.review_on ?? '');
  const {
    data: library,
    retry: refreshNumber,
    error: numberError,
  } = useControlledLoad((signal) =>
    client.list({ view: 'catalog', include_summary: true }, signal),
  );
  const [trying, setTrying] = useState(false);
  const [retained, setRetained] = useState<Original>();
  const heading = useRef<HTMLHeadingElement>(null);
  const [title, setTitle] = useState(prior?.title ?? suggested?.title ?? '');
  const [reason, setReason] = useState('');
  const [instructions, setInstructions] = useState(basis?.definition.instructions ?? '');
  const [scope, setScope] = useState<ControlledScope>(
    prior?.scope ?? { part: target?.part, operation: target?.operation, model: target?.model },
  );
  const [fields, setFields] = useState(basis?.definition.fields ?? [firstField]);
  const [intake, setIntake] = useState<Intake | null>(null);
  const [uploadId, setUploadId] = useState<string>();
  const encoded = useMemo(
    () => (intake && uploadId ? encodeChunk(intake.bytes) : ''),
    [intake, uploadId],
  );
  const [reuse, setReuse] = useState(!!basis && !forms && restore);
  const [source, setSource] = useState<ControlledDocumentApproval['source']>(
    basis?.definition.source ?? (linkedCopy ? 'Other' : 'Engineering'),
  );
  const [sourceRef, setSourceRef] = useState(basis?.definition.reference ?? linkedCopy?.name ?? '');
  const localCopy = !!linkedCopy && source === 'Other';
  const [sourceVersion, setSourceVersion] = useState(
    reuse ? (basis?.definition.source_version ?? '') : '',
  );
  const versioned = needsSourceVersion(source);
  const origin = {
    source,
    reference: sourceRef.trim() || null,
    source_version: sourceVersion.trim() || null,
  };
  const [review, setReview] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [transfer, setTransfer] = useState('');
  const media = library?.summary?.media_uploads;
  const suggestion =
    !forms && !prior ? nextDocumentNumber(library?.summary?.next_code, []) : undefined;
  const code = enteredCode ?? suggestion ?? '';
  const chosenType =
    (review && reviewedType) ||
    choices.find((item) => item.id === typeId) ||
    prior?.document_type ||
    choices[0];
  const kind = chosenType.kind;
  const organization = organizationFor(
    folder,
    tags,
    reviewOn,
    forms ? undefined : typeForApproval(chosenType),
  );
  const needReason = forms || !library?.summary?.allow_blank_reason;
  useLayoutEffect(() => {
    if (heading.current) {
      heading.current.focus({ preventScroll: true });
      heading.current.scrollIntoView({ block: 'start' });
    }
  }, [review]);
  const [confirmed, setConfirmed] = useState(false);
  const [previewSeen, seenPreview] = useState(false);
  const file = reuse ? basis?.definition.file : (linkedCopy?.file ?? intake?.file);
  const [wordEditing, setWordEditing] = useState(startWordEdit);
  const [wordChanges, setWordChanges] = useState(0);
  function returnToEditing() {
    setConfirmed(false);
    seenPreview(false);
    setError('');
    setReview(false);
  }
  usePageBack(client.system, true, () => {
    if (busy || wordEditing || trying) return;
    if (review) returnToEditing();
    else onClose();
  });
  const canEditWord =
    !linkedCopy &&
    !forms &&
    !reuse &&
    kind === 'sop' &&
    (intake
      ? intake.file.media_type === wordMime
      : prior?.status === 'current' && basis?.definition.file?.media_type === wordMime);
  function keepEdits(next: Intake, total: number) {
    setIntake(next);
    setUploadId(undefined);
    setProgress(undefined);
    setConfirmed(false);
    seenPreview(false);
    setWordChanges(total);
    setWordEditing(false);
    // A local revision must not claim to be the original version in Vault or SharePoint.
    if (needsSourceVersion(source)) {
      setSource('Engineering');
      setSourceRef('');
      setSourceVersion('');
    }
    setError('');
    onDirty?.();
  }
  const word = file?.media_type === wordMime;
  const requiresPreview = word || (!!file && extended(file.media_type));
  const template = forms ? 'form' : 'document';
  const publishScope = cleanScope(scope);
  const record = {
    code: code.trim().toUpperCase(),
    title: title.trim(),
    label: label.trim().toUpperCase(),
    reason: reason.trim(),
    instructions: instructions.trim(),
    scope: publishScope,
    expected_revision: prior?.latest_revision ?? '0',
    confirmed,
    ...(organization && { organization }),
  };
  async function recheck(copy: LinkedCopy, signal: AbortSignal) {
    setProgress(undefined);
    try {
      return await copy.read(signal);
    } catch (problem) {
      signal.throwIfAborted();
      setIntake(null);
      setUploadId(undefined);
      setConfirmed(false);
      setReview(false);
      throw problem;
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const problem =
      categoryProblem(organization) ||
      scopeProblem(publishScope, false, forms) ||
      (publishScope.occurrence && !editBom
        ? 'BOM editing permission is required to reference an occurrence.'
        : '') ||
      (forms && designProblem(fields)) ||
      (!forms && sourceProblem(origin)) ||
      (!forms && !file && 'Choose a file.') ||
      (word && kind !== 'sop' && 'Choose SOP as the document type for a Word manual.') ||
      ((prior?.latest_label === record.label || prior?.label === record.label) &&
        'Choose a new revision label.') ||
      (!record.title && 'Enter a title.') ||
      (needReason && !record.reason && 'Enter a reason for approval.');
    if (problem) return setError(problem);
    setError('');
    if (!review) {
      setCode(record.code);
      freeze(chosenType);
      setConfirmed(false);
      seenPreview(false);
      if (reuse && basis) {
        setProgress(undefined);
        void run(async (signal) => {
          setTransfer('Reading original');
          const retained = await client.original(basis, signal, setProgress);
          await verifyOutput(client, basis, signal, () => {});
          setRetained(retained);
          setReview(true);
        });
      } else if (linkedCopy || (intake && !uploadId)) {
        // The final chunk is accepted only after server-side file validation.
        // Never decode an unverified local image or PDF in the work area.
        void run(async (signal) => {
          const original = linkedCopy ? await recheck(linkedCopy, signal) : intake!;
          signal.throwIfAborted();
          if (!uploadId) {
            setTransfer('Uploading');
            setProgress(0);
            setUploadId(await client.stageFile(original, signal, setProgress));
          }
          if (linkedCopy) setIntake(original);
          setReview(true);
        });
      } else setReview(true);
      return;
    }
    if (!confirmed || (requiresPreview && !previewSeen)) return;
    setProgress(undefined);
    void run(async (signal) => {
      if (linkedCopy) await recheck(linkedCopy, signal);
      signal.throwIfAborted();
      const receipt = forms
        ? await client.approveForm({ ...record, fields: fields.map(normalizeField) }, signal)
        : await client
            .approveFile(
              {
                ...record,
                kind,
                ...origin,
                reuse_revision: reuse ? prior?.revision : null,
                upload_id: reuse ? null : uploadId,
                sha256: file!.sha256,
              },
              signal,
            )
            .catch((problem) => {
              if (
                !prior &&
                problem instanceof ControlledProblem &&
                problem.code === 'stale_publication'
              ) {
                returnToEditing();
                throw new ControlledProblem(
                  'This number is already in use. Choose Use next number or enter another one, then review again.',
                );
              }
              if (problem instanceof ControlledProblem && problem.code === 'upload_changed') {
                setUploadId(undefined);
                setConfirmed(false);
                setReview(false);
                throw new ControlledProblem(
                  'The private upload expired. Review the same file again to send a fresh copy.',
                );
              }
              throw problem;
            });
      onDone(receipt);
    });
  }
  return (
    <>
      <form
        className="cd-editor cd-stack"
        onSubmit={submit}
        aria-label={forms ? 'Form designer' : 'Document approval'}
      >
        <div className="cd-heading">
          <div>
            <p className="cd-kicker">
              {review
                ? '2 · Review and approve'
                : forms
                  ? '1 · Design a template'
                  : linkedCopy
                    ? '1 · Check file details'
                    : '1 · Add a file'}
            </p>
            <h2 tabIndex={-1} ref={heading}>
              {prior
                ? restore
                  ? 'Restore ' + reference(prior) + ' as a new revision'
                  : 'New revision of ' + prior.code
                : forms
                  ? 'Design a form'
                  : 'New document'}
            </h2>
          </div>
          <button type="button" className="workspace-button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
        </div>
        {prior && (
          <p className="cd-subtle">
            Based on {reference(prior)}. Approval replaces rev {prior.latest_label} for new work.
            Existing work keeps its pinned copy.{' '}
            {basis?.card && (
              <strong>
                {basis.card.work_count} work records use rev {prior.label}.
              </strong>
            )}
          </p>
        )}
        {prior?.withdrawn && (
          <p className="cd-warning">
            <strong>Rev {prior.label} was withdrawn.</strong> {prior.withdrawal_reason} Check that
            the problem is resolved before approving the new revision.
          </p>
        )}
        {!review ? (
          <fieldset disabled={busy} className="cd-stack">
            <p className="cd-muted">
              {forms
                ? 'Name the template and add the checks an employee will complete.'
                : linkedCopy
                  ? 'Check the details suggested from the filename.'
                  : 'Name the document and choose an original you have permission to keep.'}{' '}
              Review before approval.{' '}
              {forms
                ? 'Issue a separate copy to each job after approval.'
                : 'Pin the approved revision to work in a separate step.'}
            </p>
            <div className="cd-grid">
              <div className="cd-number">
                <label>
                  {forms ? 'Form' : 'Document'} number *
                  <input
                    value={code}
                    placeholder={forms ? 'FI-26' : 'DW-26'}
                    readOnly={Boolean(prior)}
                    required
                    maxLength={40}
                    pattern="[A-Za-z0-9][A-Za-z0-9_.\-]*"
                    title="Use letters, numbers, dashes, underscores or periods"
                    onFocus={() => {
                      // Keep a late suggestion from moving the caret or prefixing a manual ID.
                      if (!forms && !prior && enteredCode === undefined) setCode(code);
                    }}
                    onChange={(e) => setCode(e.target.value)}
                  />
                </label>
                {!forms && !prior && (suggestion || numberError) && (
                  <button
                    type="button"
                    className="workspace-button"
                    onClick={() => {
                      setCode(undefined);
                      refreshNumber();
                      setError('');
                      onDirty?.();
                    }}
                  >
                    {numberError ? 'Retry number' : 'Use next number'}
                  </button>
                )}
              </div>
              <label>
                Revision label *
                <input
                  value={label}
                  placeholder="For example, A"
                  required
                  maxLength={20}
                  pattern="[A-Za-z0-9][A-Za-z0-9_.\-]*"
                  title="Use letters, numbers, dashes, underscores or periods"
                  onChange={(e) => setLabel(e.target.value)}
                />
              </label>
              <label className="cd-span">
                Title *
                <input
                  value={title}
                  placeholder={forms ? 'Mounting plate inspection' : 'Four-hole mounting plate'}
                  required
                  maxLength={120}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              {!forms && (
                <>
                  <label>
                    Document type
                    <select
                      value={chosenType.id}
                      disabled={Boolean(prior)}
                      onChange={(e) => setTypeId(e.target.value)}
                    >
                      {choices.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Source
                    <select
                      value={source}
                      disabled={reuse && needsSourceVersion(basis?.definition.source)}
                      onChange={(e) => {
                        setSource(e.target.value as typeof source);
                        setSourceRef(
                          linkedCopy && e.target.value === 'Other' ? linkedCopy.name : '',
                        );
                        setSourceVersion('');
                      }}
                    >
                      {['Engineering', 'SharePoint', 'Vault', 'Supplier', 'Other'].map((value) => (
                        <option key={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Source reference{versioned ? ' *' : ''}
                    <input
                      readOnly={localCopy || (reuse && versioned && !!basis?.definition.reference)}
                      value={sourceRef}
                      required={versioned}
                      maxLength={120}
                      onChange={(e) => setSourceRef(e.target.value)}
                      placeholder="Internal item or document ID"
                    />
                  </label>
                  {!localCopy && (
                    <label>
                      Source version{versioned ? ' *' : ''}
                      <input
                        readOnly={reuse && versioned && !!basis?.definition.source_version}
                        value={sourceVersion}
                        required={versioned}
                        maxLength={120}
                        onChange={(e) => setSourceVersion(e.target.value)}
                        placeholder="Version of this file"
                      />
                    </label>
                  )}
                  {versioned && (
                    <p className="cd-muted cd-span">
                      Enter the {source} item and the exact version you may retain. Leave out links,
                      paths and credentials.
                    </p>
                  )}
                  {prior && (
                    <label className="cd-check cd-span">
                      <input
                        type="checkbox"
                        checked={reuse}
                        onChange={(e) => {
                          setReuse(e.target.checked);
                          if (e.target.checked && basis) {
                            setSource(basis.definition.source ?? 'Engineering');
                            setSourceRef(basis.definition.reference ?? '');
                            setSourceVersion(basis.definition.source_version ?? '');
                          } else setSourceVersion('');
                          setIntake(null);
                          setWordChanges(0);
                          setRetained(undefined);
                          setUploadId(undefined);
                        }}
                      />
                      Use the retained original from rev {prior.label}
                    </label>
                  )}
                  {linkedCopy && (
                    <p className="cd-span cd-muted">
                      <strong>Linked file · {linkedCopy.name}</strong>{' '}
                      {localCopy &&
                        'Other records a local copy. Choose SharePoint only if you know the item ID and version. '}
                      Review sends a private copy for validation. We check the original again before
                      approval.
                    </p>
                  )}
                  {canEditWord && (
                    <div className="cd-span cd-actions">
                      <button
                        type="button"
                        className="workspace-button"
                        onClick={() => setWordEditing(true)}
                      >
                        <FileCheck2 size={16} />
                        {wordChanges ? 'Continue editing' : 'Edit Word manual'}
                      </button>
                      <span className="cd-muted">
                        {wordChanges
                          ? 'Your edited copy is ready for review. The original file is unchanged.'
                          : 'Edit paragraphs and table cells here. Keep the original pictures and styles.'}
                      </span>
                    </div>
                  )}
                  {!reuse && !linkedCopy && (
                    <DocumentInput
                      label={wordChanges ? 'Replace edited copy' : 'Approved file *'}
                      fieldClass="cd-span"
                      hint={
                        <small>
                          {media
                            ? 'MP4, MOV and WebM videos use resumable transfers. Excel (.xlsx), UTF-8 text, CSV, TSV, subtitles, PDFs and images can be up to 32 MiB. DOCX manuals can be up to 8 MiB. '
                            : 'Up to 8 MiB. '}
                          Use a flat PDF up to 64 pages, a DOCX for an SOP or a single PNG or JPEG
                          up to 16 megapixels. Word text previews allow up to 300 paragraphs of
                          4,096 characters each. Remove macros, fields and external links. Choose
                          PDF for pictures or page layout. Review sends a private copy for
                          validation. Only select files you may store here.
                        </small>
                      }
                      key={wordChanges ? 'revised' : 'source'}
                      accept={
                        media ? acceptDocuments : 'application/pdf,image/png,image/jpeg,.docx'
                      }
                      required={!intake}
                      onChange={(e) => {
                        const selected = e.target.files?.[0];
                        if (
                          wordChanges &&
                          selected &&
                          !window.confirm('Replace your edited copy with this file?')
                        ) {
                          e.currentTarget.value = '';
                          return;
                        }
                        if (!selected) return;
                        setWordChanges(0);
                        setIntake(null);
                        setUploadId(undefined);
                        setProgress(undefined);
                        if (selected)
                          void run(async (signal) => {
                            setTransfer('Checking file');
                            const candidate = await prepareIntake(selected, signal, setProgress);
                            if (streamed(candidate.file) && !media)
                              throw new ControlledProblem(
                                'The matching service and Documents storage update are required for this file.',
                              );
                            signal.throwIfAborted();
                            if (!prior && candidate.file.media_type === wordMime && kind !== 'sop')
                              setTypeId('sop');
                            setIntake(candidate);
                          });
                      }}
                    />
                  )}
                  {file && (
                    <span className="cd-subtle cd-span">
                      {file.byte_length.toLocaleString()} bytes · SHA-256 {file.sha256}
                    </span>
                  )}
                </>
              )}
              <label className="cd-span">
                Instructions
                <textarea
                  rows={3}
                  placeholder="For example, check the left tab before fitting."
                  value={instructions}
                  maxLength={4000}
                  onChange={(e) => setInstructions(e.target.value)}
                />
              </label>
            </div>
            <section className="cd-stack cd-organize" aria-label="Organize this revision">
              <h3>Organize this revision</h3>
              <div className="cd-grid">
                <FolderField
                  client={client}
                  library={library?.summary}
                  value={folder}
                  change={(name) => {
                    setFolder(name);
                    onDirty?.();
                  }}
                />
                <SharedTagField
                  label="Tags, separated by commas"
                  value={tags}
                  limit={12}
                  maxLength={456}
                  placeholder="Plate, Finish"
                  change={(value) => {
                    setTags(value);
                    onDirty?.();
                  }}
                />
                <label>
                  Review on
                  <input
                    type="date"
                    value={reviewOn}
                    min="0001-01-01"
                    max="9999-12-31"
                    onChange={(e) => setReviewOn(e.target.value)}
                  />
                </label>
              </div>
              <p className="cd-muted">
                Optional. Folders and tags help people find this revision. They do not change
                access. The review date flags the current approval without withdrawing it.
              </p>
              {tagSettings?.allow_new !== false && library?.summary?.tags.length ? (
                <div className="cd-actions" role="group" aria-label="Existing tags">
                  {library.summary.tags.slice(0, 12).map((name) => {
                    const labels = organization?.tags ?? [];
                    const active = labels.includes(name);
                    return (
                      <button
                        type="button"
                        className="workspace-button"
                        key={name}
                        aria-pressed={active}
                        disabled={!active && labels.length >= 12}
                        onClick={() => {
                          setTags(
                            (active
                              ? labels.filter((tag) => tag !== name)
                              : [...labels, name]
                            ).join(', '),
                          );
                          onDirty?.();
                        }}
                      >
                        {name}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </section>
            <details
              className="cd-surface"
              open={Object.keys(publishScope).length > 0 || undefined}
            >
              <summary>Limit this {template} to specific work</summary>
              <p className="cd-muted">
                Leave blank for reuse. Each value you enter must match the work exactly.
              </p>
              <ScopeInputs scope={scope} change={setScope} />
            </details>
            {forms && (
              <ControlledFieldDesigner
                fields={fields}
                change={(next) => {
                  setFields(next);
                  onDirty?.();
                }}
              />
            )}
            <label>
              {needReason ? 'Reason for approval *' : 'Reason for approval (optional)'}
              <textarea
                required={needReason}
                value={reason}
                placeholder="What changed and why is it ready to use?"
                maxLength={1000}
                rows={2}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          </fieldset>
        ) : (
          <div className="cd-stack">
            <h3>
              {record.code} · Rev {record.label} · {record.title}
            </h3>
            <ScopeFacts scope={publishScope} />
            {organization && (
              <p className="cd-subtle">
                {[
                  organization.folder,
                  organization.tags?.join(', '),
                  organization.review_on && 'Review on ' + organization.review_on,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
            {instructions && <p className="cd-preserve">{instructions}</p>}
            {forms ? (
              <>
                <FormLayout fields={fields.map(normalizeField)} />
                <div className="cd-actions">
                  <button
                    type="button"
                    className="workspace-button"
                    disabled={busy}
                    onClick={() => setTrying(true)}
                  >
                    <ListChecks size={16} />
                    Try the form
                  </button>
                  <span className="cd-muted">
                    Test the checks before approving. No answers are saved.
                  </span>
                </div>
              </>
            ) : (
              <>
                <p>
                  {chosenType.name} · {sourceText(origin)} · {file?.byte_length.toLocaleString()}{' '}
                  bytes
                </p>
                <p className="cd-subtle">SHA-256 {file?.sha256}</p>
                {linkedCopy && !localCopy && <p>Linked file · {linkedCopy.name}</p>}
                {intake &&
                  !reuse &&
                  (encoded || (intake.blob && uploadId)) &&
                  (wordChanges ? (
                    <Suspense fallback={<p role="status">Preparing your edited manual…</p>}>
                      <ReviewedWord intake={intake} seen={() => seenPreview(true)} />
                    </Suspense>
                  ) : (
                    <OriginalPreview
                      context={client.context}
                      encoded={encoded}
                      blob={intake.blob}
                      type={intake.file.media_type}
                      title={title}
                      onPageRendered={requiresPreview ? () => seenPreview(true) : undefined}
                    />
                  ))}
                {reuse && retained && (
                  <>
                    <p>Using the retained original from rev {prior?.label}.</p>
                    <OriginalPreview
                      context={client.context}
                      onPageRendered={requiresPreview ? () => seenPreview(true) : undefined}
                      encoded={retained.encoded}
                      blob={retained.blob}
                      type={retained.file.media_type}
                      title={title}
                    />
                  </>
                )}
              </>
            )}
            <p className="cd-preserve">
              <strong>Reason</strong> {reason.trim() || 'None provided'}
            </p>
            <label className="cd-check">
              <input
                type="checkbox"
                required
                checked={confirmed}
                disabled={busy || (requiresPreview && !previewSeen)}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              I have reviewed revision {record.label} and am authorized to retain and approve it for
              use now.
            </label>
          </div>
        )}
        {busy && (
          <p role="status">
            {progress === undefined
              ? 'Checking…'
              : progress < 100
                ? transfer + ' · ' + progress + '%'
                : 'Verifying the original…'}
            {!review && progress !== undefined && (
              <button type="button" className="workspace-button" onClick={cancel}>
                Cancel transfer
              </button>
            )}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="cd-actions cd-editor-actions">
          {review && (
            <button
              type="button"
              className="workspace-button"
              disabled={busy}
              onClick={returnToEditing}
            >
              Back to editing
            </button>
          )}
          <button
            type="submit"
            className="workspace-primary"
            disabled={busy || (review && !confirmed)}
          >
            {review ? <CheckCheck size={16} /> : <FileCheck2 size={16} />}
            {review ? 'Approve revision' : 'Review revision'}
          </button>
          <span className="cd-muted">
            {review ? 'Approval takes effect now.' : '* Required · Unsaved in this window'}
          </span>
        </div>
      </form>
      {wordEditing && canEditWord && (
        <Suspense fallback={<p role="status">Opening the Word editor…</p>}>
          <WordDesk
            client={client}
            intake={intake ?? undefined}
            basis={basis}
            validated={!!uploadId || !!wordChanges}
            done={keepEdits}
            cancel={() => setWordEditing(false)}
            markDirty={onDirty}
          />
        </Suspense>
      )}
      {trying && (
        <TrialForm
          fields={fields.map(normalizeField)}
          title={title}
          instructions={instructions}
          close={() => setTrying(false)}
        />
      )}
    </>
  );
}
