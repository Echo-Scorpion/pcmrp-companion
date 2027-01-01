import { useEffect, useRef, useState } from 'react';
import { counter, sameContext } from '../lib/remoteProtocol';
import { reviewServiceSuggestion } from './client';
import type { ReviewSuggestionBody, ServiceContext, SuggestionReview } from './generated/types.gen';
import { reviewLabels } from './suggestionStatus';
import { useSessionWork } from './sessionWork';

type Pending = { id: string; body: ReviewSuggestionBody };

export function SuggestionReviewEditor({
  context,
  identity,
  review,
  guarded,
  supportsOutcomes,
  onCancel,
  onSaved,
  onAccessLost,
}: {
  context: ServiceContext;
  identity: string;
  review: SuggestionReview;
  guarded: boolean;
  supportsOutcomes: boolean;
  onCancel: () => void;
  onSaved: () => void;
  onAccessLost: () => void;
}) {
  const [state, setState] = useState<ReviewSuggestionBody['state']>(
    review.linked_to ? 'linked' : review.state,
  );
  const [target, setTarget] = useState(review.linked_to ?? '');
  const [note, setNote] = useState(review.internal_note ?? '');
  const [reply, setReply] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [stale, setStale] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const linking = state === 'linked';
  const invalidTarget = linking && (!counter(target) || target === '0' || target === identity);
  const tooLong = Array.from(reply.trim()).length > 800 || Array.from(note.trim()).length > 800;
  const changed =
    !!reply.trim() ||
    note.trim() !== (review.internal_note ?? '') ||
    (linking ? target !== review.linked_to : !!review.linked_to || state !== review.state);
  const canSave = changed && !tooLong && !invalidTarget && !stale;
  const confirmed = useSessionWork('suggestions', pending ? 'pending' : changed ? 'draft' : null);

  async function save() {
    if (!canSave || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const command = pending ?? {
      id: crypto.randomUUID(),
      body: {
        expected_context: context,
        suggestion_id: identity,
        expected_revision: review.revision,
        ...(guarded && { expected_state: review.state }),
        state,
        linked_to: linking ? target : null,
        internal_note: note.trim() || null,
        reply: reply.trim() || null,
      },
    };
    setSaving(true);
    setNotice('');
    setPending(command);
    try {
      const { response, data, error } = await reviewServiceSuggestion({
        body: command.body,
        headers: { 'X-PCMRP-Contract': 'companion-v1', 'X-PCMRP-Command-Id': command.id },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (
        response?.status === 401 ||
        response?.status === 403 ||
        error?.error === 'context_changed' ||
        (data && !sameContext(data.context, context))
      ) {
        onAccessLost();
        return;
      }
      if (response?.status === 409) {
        setPending(null);
        if (error?.error === 'outcome_unavailable') {
          setNotice('Ask the service owner to update suggestion reviews, then refresh the inbox.');
        } else if (error?.error === 'invalid_suggestion_link') {
          setNotice(
            'Choose an existing, independent suggestion. Linked reviews cannot form chains.',
          );
        } else {
          setStale(true);
          setNotice('This review changed. Copy any draft text, then cancel and refresh the inbox.');
        }
        return;
      }
      if (response?.status === 400 || response?.status === 422) {
        setPending(null);
        setNotice(
          'Check the suggestion number and enter up to 800 characters of plain text in each field.',
        );
        return;
      }
      if (response?.status !== 200 || data?.contract !== 'companion-v1' || !counter(data.revision))
        throw new Error();
      confirmed?.('suggestions');
      onSaved();
    } catch {
      if (!controller.signal.aborted)
        setNotice(
          'Save could not be confirmed. Retry this review or refresh before editing again.',
        );
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setSaving(false);
      }
    }
  }

  return (
    <form
      className="suggestion-review"
      aria-label={'Review suggestion #' + identity}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={saving || !!pending}>
        <label>
          Review status
          <select
            autoFocus
            value={state}
            onChange={(event) => setState(event.target.value as typeof state)}
          >
            {Object.entries(reviewLabels)
              .filter(([key]) =>
                supportsOutcomes
                  ? key !== 'resolved' || review.state === 'resolved'
                  : ['received', 'reviewing', 'resolved'].includes(key),
              )
              .map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            {!review.linked_count && <option value="linked">Follow another suggestion</option>}
          </select>
        </label>
        {!supportsOutcomes && (
          <p>
            Ask the service owner to update suggestion reviews for In progress, Complete and Not
            doing.
          </p>
        )}
        {linking && (
          <label>
            Follow suggestion number
            <input
              inputMode="numeric"
              value={target}
              maxLength={19}
              onChange={(event) => setTarget(event.target.value.trim())}
              aria-invalid={!!target && invalidTarget}
            />
          </label>
        )}
        {invalidTarget && <p>Enter another suggestion’s number.</p>}
        {linking && (
          <p>Only its status will be shared. Each sender sees their own message and replies.</p>
        )}
        {!linking && review.linked_to && (
          <p>Saving will detach this suggestion from #{review.linked_to}.</p>
        )}
        {review.linked_count > 0 && (
          <p>{review.linked_count} other suggestions follow this status. Replies stay separate.</p>
        )}
        <label>
          Private administrator note
          <textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
        <label>
          Reply to this sender
          <textarea rows={2} value={reply} onChange={(event) => setReply(event.target.value)} />
        </label>
        <p>
          Only the status and this reply appear in the sender’s history. Up to 800 characters per
          field.
        </p>
        {tooLong && <p role="alert">Shorten each field to 800 characters.</p>}
      </fieldset>
      {notice && (
        <p role="alert" className="settings-notice">
          {notice}
        </p>
      )}
      <div className="settings-form-actions">
        <button
          className="settings-button"
          type="button"
          disabled={saving}
          onClick={pending ? onSaved : onCancel}
        >
          {pending ? 'Close and refresh' : 'Cancel'}
        </button>
        <button className="settings-button workspace-primary" disabled={saving || !canSave}>
          {saving ? 'Saving…' : pending ? 'Retry review' : 'Save review'}
        </button>
      </div>
    </form>
  );
}
