import { DeclineEcn } from './DeclineEcn';
import { useEffect, useRef, useState } from 'react';
import { canonicalUuid } from '../lib/remoteProtocol';
import { pause } from '../pilot/lifecycle';
import { ReturnPartEcn } from './ReturnPartEcn';
import { EcnCorrections } from './EcnCorrections';
import { PartReviewEvidence } from './PartReviewEvidence';
import { PriorPartReview } from './PartSourceReview';
import { partFieldLabels as fields, partFieldValue as value } from './partMasterChanges';
import {
  changeBomWorkspace,
  readBomWorkspace,
  WorkspaceAccessChanged,
} from './engineeringWorkspaceClient';
import { EngineeringScope } from './ActionScopeNote';
import type {
  EcnQueueItem,
  PartDetailResult,
  PartMasterFields,
  PartEcn,
  ServiceContext,
} from './generated/types.gen';

type Authority = { context: ServiceContext; onAccessLost: () => void };
function operationId(value: unknown): value is string {
  return canonicalUuid(value) && value !== '00000000-0000-0000-0000-000000000000';
}

export function PartEcnReview({
  authority,
  row,
  allowed,
  supportsDecline,
  onBusyChange,
  onFinish,
  onReturned,
  onChanged,
}: {
  authority: Authority;
  row: EcnQueueItem;
  allowed: boolean;
  supportsDecline: boolean;
  onBusyChange: (busy: boolean) => void;
  onFinish: (message: string) => void;
  onReturned: (number: string, warnings: string[]) => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<PartDetailResult>();
  const [message, setMessage] = useState('');
  const [reviewVersion, setReviewVersion] = useState(0);
  const [sending, setSending] = useState(false);
  const current = useRef<AbortController | null>(null);
  useEffect(() => {
    const call = new AbortController();
    current.current = call;
    void readBomWorkspace(
      authority,
      { action: 'part_detail', part_number: row.part_number, proposal_id: row.proposal_id },
      call.signal,
    )
      .then((data) => {
        const draft = data.draft;
        if (
          data.part_number !== row.part_number ||
          draft?.proposal_id !== row.proposal_id ||
          draft.revision !== row.revision ||
          draft.part_number !== row.part_number ||
          draft.status !== row.status
        )
          throw new Error('This ECN has changed. Refresh the queue to see its current status.');
        setDetail(data);
      })
      .catch((e: unknown) => {
        if (!call.signal.aborted)
          setMessage(e instanceof Error ? e.message : 'Could not read this ECN.');
      });
    return () => {
      call.abort();
      onBusyChange(false);
    };
  }, [
    authority,
    row.part_number,
    row.proposal_id,
    row.revision,
    row.status,
    onBusyChange,
    reviewVersion,
  ]);
  const draft = detail?.draft;
  const unconfirmed =
    !!draft?.operation_id &&
    ['queued', 'not_confirmed', 'readback_mismatch'].includes(draft.release_outcome ?? '');
  async function decide() {
    const signal = current.current?.signal;
    if (
      !signal ||
      signal.aborted ||
      !draft ||
      !detail ||
      sending ||
      !allowed ||
      draft.status === 'verified'
    )
      return;
    const command = {
      part_number: draft.part_number,
      expected_revision: draft.revision,
      proposal_id: draft.proposal_id,
      reason: draft.reason,
    };
    const sameReceipt = (r: {
      parents: string[];
      revision?: number | null;
      proposal_id?: string | null;
    }) =>
      r.parents.length === 1 &&
      r.parents[0] === draft.part_number &&
      r.revision === draft.revision &&
      r.proposal_id === draft.proposal_id;
    setSending(true);
    onBusyChange(true);
    setMessage('');
    try {
      if (draft.status === 'submitted') {
        const r = await changeBomWorkspace(
          authority,
          { ...command, action: 'approve_part' },
          signal,
        );
        if (!sameReceipt(r) || r.status !== 'approved')
          throw new Error('Approval could not be confirmed. Refresh the queue.');
        onChanged();
        if (!detail.release_available) {
          onFinish('Part ECN approved. It is awaiting pc/MRP.');
          return;
        }
      }
      let knownOperation = draft.operation_id;
      let sendError = '';
      try {
        const r = await changeBomWorkspace(
          authority,
          { ...command, action: 'release_part' },
          signal,
        );
        if (
          !sameReceipt(r) ||
          !operationId(r.operation_id) ||
          (knownOperation && knownOperation !== r.operation_id)
        )
          throw new Error('The release receipt did not match this ECN.');
        knownOperation = r.operation_id;
        if (r.status === 'verified') {
          onChanged();
          onFinish('Part ECN released and verified in pc/MRP.');
          return;
        }
        if (!['queued', 'not_confirmed'].includes(r.status)) {
          onFinish('Part ECN approved. pc/MRP reported ' + r.status.replaceAll('_', ' ') + '.');
          return;
        }
      } catch (error) {
        signal.throwIfAborted();
        sendError = error instanceof Error ? error.message : 'Release could not be confirmed.';
      }
      setMessage('Checking pc/MRP release confirmation…');
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(16_000)]);
      for (const delay of [0, 600, 1500, 3000, 5000]) {
        await pause(deadline, delay);
        if (deadline.aborted) break;
        const result = await readBomWorkspace(
          authority,
          { action: 'part_detail', part_number: draft.part_number, proposal_id: draft.proposal_id },
          deadline,
        ).catch((error: unknown) => {
          signal.throwIfAborted();
          if (error instanceof WorkspaceAccessChanged) throw error;
          return undefined;
        });
        if (!result) continue;
        const found = result.draft;
        if (
          result.part_number !== draft.part_number ||
          found?.proposal_id !== draft.proposal_id ||
          found.revision !== draft.revision ||
          found.part_number !== draft.part_number ||
          (found.operation_id != null && !operationId(found.operation_id)) ||
          (knownOperation && found.operation_id && found.operation_id !== knownOperation)
        )
          throw new Error('The confirmation did not match this ECN. Refresh the queue.');
        if (found.operation_id) knownOperation = found.operation_id;
        if (
          found.operation_id &&
          found.status === 'verified' &&
          found.release_outcome === 'verified'
        ) {
          onChanged();
          onFinish('Part ECN released and verified in pc/MRP.');
          return;
        }
        if (
          found.release_outcome &&
          !['queued', 'not_confirmed', 'verified'].includes(found.release_outcome)
        ) {
          onFinish(
            'pc/MRP reported ' +
              found.release_outcome.replaceAll('_', ' ') +
              '. Refresh the queue to review the approved ECN.',
          );
          return;
        }
      }
      onFinish(sendError || 'Part ECN approved. Release is awaiting confirmation.');
    } catch (e) {
      if (!signal.aborted)
        onFinish(e instanceof Error ? e.message : 'Refresh the queue to check this ECN.');
    } finally {
      if (!signal.aborted) {
        setSending(false);
        onBusyChange(false);
      }
    }
  }
  return (
    <>
      {message && (
        <p role="status" className="brq-notice">
          {message}
        </p>
      )}
      {!detail && !message && <p role="status">Reading saved proposal…</p>}
      {draft && detail && (
        <>
          <dl className="brq-metadata">
            <div>
              <dt>Change</dt>
              <dd>
                {
                  { create: 'Create part', duplicate: 'Duplicate part', edit: 'Edit part' }[
                    draft.mode
                  ]
                }
              </dd>
            </div>
            {draft.mode === 'duplicate' && draft.source_part_number && (
              <div>
                <dt>Copied from</dt>
                <dd>{draft.source_part_number}</dd>
              </div>
            )}
            <div>
              <dt>Submitted by</dt>
              <dd>{draft.submitted_by}</dd>
            </div>
            {draft.submitted_at && (
              <div>
                <dt>Submitted</dt>
                <dd>{new Date(draft.submitted_at).toLocaleString()}</dd>
              </div>
            )}
            {draft.approved_by && (
              <div>
                <dt>Approved by</dt>
                <dd>{draft.approved_by}</dd>
              </div>
            )}
            {draft.verified_at && (
              <div>
                <dt>Verified in pc/MRP</dt>
                <dd>{new Date(draft.verified_at).toLocaleString()}</dd>
              </div>
            )}
          </dl>
          <h3>Reason for change</h3>
          <p className="brq-reason">{draft.reason}</p>
          <PartChanges draft={draft} />
          {draft.rebased_from && (
            <PriorPartReview key={draft.rebased_from} authority={authority} draft={draft} />
          )}
          {draft.review && (
            <PartReviewEvidence
              review={draft.review}
              before={draft.before}
              proposed={draft.proposed}
            />
          )}
          <EcnCorrections
            rows={draft.corrections}
            resolve={
              allowed && draft.status === 'submitted'
                ? {
                    authority,
                    kind: 'part',
                    part_number: draft.part_number,
                    expected_revision: draft.revision,
                    proposal_id: draft.proposal_id,
                    busy: sending,
                    onBusyChange: (v) => {
                      setSending(v);
                      onBusyChange(v);
                    },
                    onResolved: () => {
                      setDetail(undefined);
                      setReviewVersion((n) => n + 1);
                      onChanged();
                    },
                  }
                : undefined
            }
          />
          {draft.status !== 'verified' && (
            <div className="brq-decision">
              <EngineeringScope
                context={authority.context}
                subject="part ECN"
                pending={draft.status === 'submitted'}
                available={detail.release_available === true}
                target={detail.release_target}
                due
                unconfirmed={unconfirmed}
                needsType={(draft.before?.part_type ?? '') !== (draft.proposed.part_type ?? '')}
              />
              {detail.release_notice && <p>{detail.release_notice}</p>}
              {allowed ? (
                <button
                  className="workspace-primary"
                  disabled={
                    sending ||
                    draft.corrections?.some((r) => r.open) ||
                    (draft.status === 'approved' && !detail.release_available)
                  }
                  onClick={() => void decide()}
                >
                  {draft.status === 'approved'
                    ? unconfirmed
                      ? 'Resolve original release'
                      : 'Send to pc/MRP'
                    : detail.release_available
                      ? 'Approve and send to pc/MRP'
                      : 'Approve'}
                </button>
              ) : (
                <p className="brq-permission">
                  Engineering release permission is required for approval.
                </p>
              )}
              {allowed &&
                supportsDecline &&
                draft.status === 'submitted' &&
                !draft.operation_id &&
                !draft.release_outcome && (
                  <DeclineEcn
                    authority={authority}
                    row={row}
                    disabled={sending}
                    onBusyChange={onBusyChange}
                    onChanged={onChanged}
                    onFinish={onFinish}
                    target={{
                      action: 'decline_part',
                      part_number: draft.part_number,
                      proposal_id: draft.proposal_id,
                      expected_revision: draft.revision,
                    }}
                  />
                )}
              {allowed && (
                <ReturnPartEcn
                  detail={detail}
                  authority={authority}
                  busy={sending}
                  onBusyChange={(v) => {
                    setSending(v);
                    onBusyChange(v);
                  }}
                  onReturned={(number, warnings) => {
                    onChanged();
                    onReturned(number, warnings);
                  }}
                />
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}

export function PartChanges({ draft }: { draft: PartEcn }) {
  return (
    <div className="brq-diff">
      <h3>Part changes</h3>
      {draft.before && draft.before.part_kind !== draft.proposed.part_kind && (
        <p role="note">
          {draft.proposed.part_kind === 'A'
            ? 'Material planning can use this item’s BOM after release.'
            : 'Material planning will stop expanding this item’s BOM after release. The BOM stays on file.'}
        </p>
      )}
      {draft.before && draft.before.unit !== draft.proposed.unit && (
        <p role="note">
          The stock unit changes how quantities are interpreted. Existing stock balances and
          transaction quantities keep their recorded numbers.
        </p>
      )}
      <table>
        <thead>
          <tr>
            <th>Field</th>
            <th>Before</th>
            <th>Proposed</th>
          </tr>
        </thead>
        <tbody>
          {(Object.keys(fields) as (keyof PartMasterFields)[])
            .filter((key) => (draft.before?.[key] ?? '') !== (draft.proposed[key] ?? ''))
            .map((key) => (
              <tr key={key}>
                <th scope="row">{fields[key]}</th>
                <td>{value(key, draft.before?.[key])}</td>
                <td>{value(key, draft.proposed[key])}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
