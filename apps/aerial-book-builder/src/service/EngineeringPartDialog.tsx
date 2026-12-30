import { useEffect, useId, useRef, useState } from 'react';
import { ClipboardCheck, Copy } from 'lucide-react';
import type {
  PartDetailResult,
  PartEvidence,
  PartMasterFields,
  SavePart,
} from './generated/types.gen';
import { changeBomWorkspace, readBomWorkspace } from './engineeringWorkspaceClient';
import { EngineeringPartTypeSelect } from './EngineeringPartTypeSelect';
import { PartReviewEvidence } from './PartReviewEvidence';
import { PartSourceReview } from './PartSourceReview';
import { onCurrentMaster, partFieldNames } from './partMasterChanges';
import { confirmedPartRevision } from './partReviewState';
import { EcnCorrections } from './EcnCorrections';
import { usePartReview } from './usePartReview';
import { LookupDialog } from './LookupDialog';
import './duplicateBom.css';

type Authority = Parameters<typeof readBomWorkspace>[0];
export type PartIntent = { mode: SavePart['mode']; partNumber?: string; warnings?: string[] };
function openDraft(detail?: PartDetailResult) {
  const draft = detail?.draft;
  return draft &&
    (draft.status === 'preliminary' || draft.status === 'submitted' || draft.status === 'approved')
    ? draft
    : undefined;
}
type Fields = Required<PartMasterFields>;
const empty: Fields = { description: '', unit: 'EA', part_kind: 'P', location: '', part_type: '' };
function fieldsOf(part: PartMasterFields): Fields {
  return { ...empty, ...part };
}

export default function EngineeringPartDialog({
  authority,
  intent,
  canEdit,
  canAssignType,
  canPurchase,
  onClose,
  onDuplicate,
  onSaved,
  onOpenEcns,
}: {
  authority: Authority;
  intent: PartIntent;
  canEdit: boolean;
  canAssignType: boolean;
  canPurchase: boolean;
  onClose: () => void;
  onDuplicate: (number: string) => void;
  onSaved: (number: string, proposalId: string, fields: PartMasterFields) => void;
  onOpenEcns: (number: string, proposalId: string, fields: PartMasterFields) => void;
}) {
  const [detail, setDetail] = useState<PartDetailResult>();
  const [number, setNumber] = useState(intent.mode === 'edit' ? (intent.partNumber ?? '') : '');
  const [fields, setFields] = useState<Fields>(empty);
  const [reason, setReason] = useState<string>();
  const [reference, setReference] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saved, setSaved] = useState<{
    revision: number;
    id: string;
    values: Fields;
    review?: PartEvidence | null;
  }>();
  const [reviewedSource, setReviewedSource] = useState<string>();
  const pending = useRef<AbortController | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const instructions = useId();
  useEffect(() => {
    const task = new AbortController();
    if (intent.partNumber) {
      void readBomWorkspace(
        authority,
        { action: 'part_detail', part_number: intent.partNumber },
        task.signal,
      )
        .then((result) => {
          if (task.signal.aborted) return;
          const draft = intent.mode === 'edit' ? openDraft(result) : undefined;
          const source = draft?.proposed ?? result.current;
          if (result.part_number !== intent.partNumber || !source)
            throw new Error('This part could not be opened.');
          setDetail(result);
          const values = fieldsOf(source);
          if (intent.mode === 'duplicate' && !canAssignType) values.part_type = '';
          setFields(values);
          if (draft?.status === 'preliminary') {
            setSaved({
              revision: draft.revision,
              id: draft.proposal_id,
              values: fieldsOf(draft.proposed),
              review: draft.review,
            });
            setReason(draft.reason.trim() ? draft.reason : undefined);
          }
        })
        .catch((e: unknown) => {
          if (!task.signal.aborted)
            setError(e instanceof Error ? e.message : 'Could not open this part.');
        });
    }
    return () => {
      task.abort();
      pending.current?.abort();
    };
  }, [authority, intent, attempt, canAssignType]);
  const draft = intent.mode === 'edit' ? openDraft(detail) : undefined;
  const mode = draft?.mode ?? intent.mode;
  const defaultReason = mode === 'edit' ? '' : 'New part needed';
  const submissionReason = reason?.trim() || defaultReason;
  const pendingReview = draft?.status === 'submitted' || draft?.status === 'approved';
  const ready = !intent.partNumber || !!detail;
  const readOnly = !canEdit || !!pendingReview;
  const stale =
    draft?.status === 'preliminary' &&
    mode === 'edit' &&
    draft.before &&
    detail?.current &&
    draft.source_fingerprint !== detail.source_fingerprint &&
    draft.proposal_id === saved?.id
      ? draft
      : undefined;
  const reviewing = !!stale && reviewedSource === detail?.source_fingerprint;
  useEffect(() => {
    // The duplicate or edit fields may arrive after the dialog has taken focus.
    if (!ready || readOnly || !intent.partNumber || form.current?.contains(document.activeElement))
      return;
    form.current?.querySelector<HTMLElement>('[data-part-start]:enabled')?.focus();
  }, [ready, readOnly, intent.partNumber, reviewing]);
  const locked = !ready || busy || readOnly || (!!stale && !reviewing);
  const target = number.trim().toUpperCase();
  const clean: Fields = {
    ...fields,
    description: fields.description.trim(),
    unit:
      mode === 'edit' && fields.unit === detail?.current?.unit
        ? fields.unit
        : fields.unit.trim().toUpperCase(),
    location: fields.location.trim(),
  };
  const previous =
    saved?.values ?? (mode === 'edit' && detail?.current ? fieldsOf(detail.current) : undefined);
  const changed = !previous || partFieldNames.some((key) => clean[key] !== previous[key]);
  const sameAsMaster =
    reviewing && !partFieldNames.some((key) => clean[key] !== detail?.current?.[key]);
  const comparable =
    ready &&
    !readOnly &&
    (!stale || reviewing) &&
    !!target &&
    !!clean.description &&
    (intent.mode !== 'duplicate' || target !== intent.partNumber);
  const needsReview =
    reviewing ||
    mode !== 'edit' ||
    detail?.current?.description !== clean.description ||
    detail?.current?.unit !== clean.unit ||
    detail?.current?.part_kind !== clean.part_kind ||
    !!saved?.review;
  const comparison = usePartReview(
    authority,
    comparable && needsReview
      ? {
          action: 'part_review',
          part_number: target,
          mode,
          fields: clean,
          supplier_reference: reference?.trim(),
        }
      : undefined,
    reviewing ? undefined : saved?.review,
    reviewing,
  );
  const valid = comparable && !locked && !sameAsMaster && comparison.ready;
  const needsSave = reviewing || changed || comparison.changed || reference !== undefined;
  const hasChanges = !!saved || needsSave;
  const title =
    intent.mode === 'duplicate' ? 'Duplicate part' : intent.mode === 'create' ? 'New part' : number;
  const guidance =
    ready && !locked && !sameAsMaster && !comparison.error && !comparison.loading
      ? nextStep()
      : undefined;
  function nextStep() {
    if (!target)
      return 'Enter a new part number. Saving checks whether that number is already in use.';
    if (intent.mode === 'duplicate' && target === intent.partNumber)
      return 'Choose a different number for the copy. The original part stays unchanged.';
    if (!clean.description) return 'Enter a description to check for matching parts.';
    if (!comparison.ready)
      return 'Explain how this part differs from the possible duplicates before saving.';
    if (!hasChanges)
      return 'Edit a field to start a Preliminary. Use Duplicate part to create a separate part number.';
    if (!comparison.resolved)
      return 'You can save this Preliminary now. Finish checking affected quantities before submitting.';
    if (!submissionReason)
      return 'You can save this Preliminary now. Add a reason to send it to Engineering for review.';
    if (saved && !needsSave)
      return `Preliminary ${saved.revision} is saved. Submit this revision to Engineering for review.`;
    return 'Save preliminary to finish later, or submit to Engineering for review. Inventory changes only after release.';
  }
  function change<K extends keyof Fields>(key: K, value: Fields[K]) {
    setFields((current) => ({ ...current, [key]: value }));
  }
  async function save(submit: boolean) {
    if (
      !valid ||
      !hasChanges ||
      (submit && (!submissionReason || !comparison.resolved)) ||
      pending.current
    )
      return;
    const task = new AbortController();
    pending.current = task;
    setBusy(true);
    setError('');
    try {
      let version = saved;
      if (needsSave || !version) {
        const basis = version ?? (intent.mode === 'edit' ? detail?.draft : null);
        const expectedRevision = basis?.revision ?? 0;
        const sourcePart = draft
          ? draft.source_part_number
          : mode === 'create'
            ? undefined
            : intent.partNumber;
        const response = await changeBomWorkspace(
          authority,
          {
            action: 'save_part',
            part_number: target,
            mode,
            source_part_number: sourcePart,
            source_fingerprint:
              mode === 'create'
                ? undefined
                : mode === 'edit'
                  ? detail?.source_fingerprint
                  : (draft?.source_fingerprint ?? detail?.source_fingerprint),
            rebase_from: reviewing ? stale?.proposal_id : undefined,
            expected_revision: expectedRevision,
            fields: clean,
            supplier_reference: reference?.trim(),
            decision: comparison.decision,
          },
          task.signal,
        );
        version = {
          ...confirmedPartRevision(response, target, {
            action: 'save_part',
            revision: expectedRevision,
            id: version?.id ?? (intent.mode === 'edit' ? detail?.draft?.proposal_id : undefined),
          }),
          values: clean,
          review:
            comparison.result && comparison.decision
              ? {
                  ...comparison.result.review,
                  ...comparison.decision,
                  complete: comparison.resolved,
                }
              : undefined,
        };
        if (!task.signal.aborted) setSaved(version);
      }
      if (task.signal.aborted) return;
      if (!submit) {
        onSaved(target, version.id, version.values);
        return;
      }
      const response = await changeBomWorkspace(
        authority,
        {
          action: 'submit_part',
          part_number: target,
          expected_revision: version.revision,
          proposal_id: version.id,
          reason: submissionReason,
        },
        task.signal,
      );
      const submitted = confirmedPartRevision(response, target, {
        action: 'submit_part',
        revision: version.revision,
        id: version.id,
      });
      if (!task.signal.aborted) onOpenEcns(target, submitted.id, version.values);
    } catch (e) {
      if (!task.signal.aborted)
        setError(e instanceof Error ? e.message : 'Could not save this engineering change.');
    } finally {
      pending.current = null;
      if (!task.signal.aborted) setBusy(false);
    }
  }
  return (
    <LookupDialog
      title={title}
      closeLabel="Close part"
      onClose={() => {
        if (!pending.current) onClose();
      }}
    >
      <form
        ref={form}
        className="duplicate-bom-form engineering-part-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
      >
        {intent.warnings !== undefined && (
          <div role="status">
            <strong>Returned for correction</strong>
            {intent.warnings.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </div>
        )}
        {intent.mode === 'duplicate' && (
          <p>
            Copying the part details from <strong>{intent.partNumber}</strong>.
          </p>
        )}
        {!ready && !error && <p role="status">Opening part details…</p>}
        {ready && (
          <>
            <EcnCorrections rows={draft?.corrections} />
            {stale && detail?.current && (
              <PartSourceReview
                prior={stale}
                current={detail.current}
                reviewing={reviewing}
                onReview={
                  readOnly
                    ? undefined
                    : () => {
                        if (!stale.before || !detail.current) return;
                        setFields(
                          fieldsOf(onCurrentMaster(stale.before, stale.proposed, detail.current)),
                        );
                        setReviewedSource(detail.source_fingerprint);
                      }
                }
              />
            )}
            {sameAsMaster && (
              <p role="status">
                The fields match the current master. Enter a change to save another Preliminary.
              </p>
            )}
            {intent.mode === 'edit' && (
              <div className="engineering-part-summary">
                <strong>{draft ? `ECN · ${draft.status}` : 'Inventory part'}</strong>
                {canEdit && detail?.current && (
                  <button
                    type="button"
                    className="settings-button"
                    disabled={busy || (changed && !readOnly)}
                    onClick={() => onDuplicate(target)}
                  >
                    <Copy size={15} aria-hidden />
                    Duplicate part
                  </button>
                )}
              </div>
            )}
            {intent.mode !== 'edit' && (
              <label>
                New part number
                <input
                  data-part-start
                  value={number}
                  maxLength={31}
                  required
                  disabled={locked || !!saved}
                  onChange={(e) => setNumber(e.target.value)}
                />
              </label>
            )}
            <label>
              Description
              <input
                data-part-start
                value={fields.description}
                maxLength={90}
                required
                disabled={locked}
                onChange={(e) => change('description', e.target.value)}
              />
            </label>
            <div className="engineering-part-fields">
              <label>
                pc/MRP class
                <select
                  value={fields.part_kind}
                  disabled={locked}
                  onChange={(e) => change('part_kind', e.target.value === 'A' ? 'A' : 'P')}
                >
                  <option value="P">Part</option>
                  <option value="A">Assembly</option>
                </select>
              </label>
              <EngineeringPartTypeSelect
                value={fields.part_type}
                allowAutomatic={mode !== 'edit' || !detail?.current?.part_type}
                disabled={locked || !canAssignType}
                onChange={(value) => change('part_type', value)}
              />
              <label>
                Stock unit
                <input
                  value={fields.unit}
                  maxLength={6}
                  disabled={locked}
                  onChange={(e) => change('unit', e.target.value)}
                />
              </label>
              <label>
                Location
                <input
                  value={fields.location}
                  maxLength={6}
                  disabled={locked}
                  onChange={(e) => change('location', e.target.value)}
                />
              </label>
            </div>
            {canPurchase && mode !== 'edit' && !readOnly && (
              <label>
                Supplier reference for matching
                <input
                  value={reference ?? ''}
                  maxLength={120}
                  disabled={locked}
                  onChange={(e) => setReference(e.target.value)}
                />
                <small>
                  Optional. Used for comparison only. Leave untouched to keep a saved match key.
                </small>
              </label>
            )}
            {comparison.loading && (
              <p role="status">Checking matching parts and affected quantities…</p>
            )}
            {comparison.error && (
              <div role="alert">
                {comparison.error}
                <button type="button" className="settings-button" onClick={comparison.refresh}>
                  Retry comparison
                </button>
              </div>
            )}
            {comparison.result && (
              <>
                {!!reference?.trim() && !comparison.result.reference_available && (
                  <p role="note">
                    Released supplier references are unavailable. Saved Preliminary references were
                    checked.
                  </p>
                )}
                <PartReviewEvidence
                  review={comparison.result.review}
                  documents={comparison.result.documents}
                  before={mode === 'edit' ? detail?.current : null}
                  proposed={clean}
                  decision={comparison.decision}
                  onChange={comparison.setDecision}
                  disabled={locked}
                  refresh={comparison.refresh}
                />
              </>
            )}
            {readOnly && !stale && draft?.review && (
              <PartReviewEvidence
                review={draft.review}
                before={draft.before}
                proposed={draft.proposed}
              />
            )}
            {!readOnly && (
              <label>
                Reason for change{' '}
                <small>{defaultReason ? 'Optional' : 'Required to submit for review'}</small>
                <textarea
                  value={reason ?? defaultReason}
                  rows={2}
                  maxLength={2000}
                  disabled={locked}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
            )}
          </>
        )}
        {error && (
          <div role="alert" className="bom-error">
            {error}
            {!ready && (
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setAttempt((n) => n + 1);
                }}
              >
                Retry
              </button>
            )}
          </div>
        )}
        {guidance && (
          <p className="engineering-part-next" id={instructions}>
            {guidance}
          </p>
        )}
        <footer>
          <button type="button" className="settings-button" disabled={busy} onClick={onClose}>
            {readOnly ? 'Close' : 'Cancel'}
          </button>
          {pendingReview && draft && (
            <button
              type="button"
              className="workspace-primary"
              onClick={() => onOpenEcns(target, draft.proposal_id, draft.proposed)}
            >
              Open ECN
            </button>
          )}
          {!readOnly && (
            <>
              <button
                className="settings-button"
                aria-describedby={guidance ? instructions : undefined}
                disabled={!valid || !needsSave}
              >
                Save preliminary
              </button>
              <button
                type="button"
                className="workspace-primary"
                aria-describedby={guidance ? instructions : undefined}
                disabled={!valid || !hasChanges || !submissionReason || !comparison.resolved}
                onClick={() => void save(true)}
              >
                <ClipboardCheck size={16} aria-hidden />
                Submit for review
              </button>
            </>
          )}
        </footer>
      </form>
    </LookupDialog>
  );
}
