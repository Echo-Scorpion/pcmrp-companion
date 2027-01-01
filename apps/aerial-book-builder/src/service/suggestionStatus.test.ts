import { describe, expect, it, vi } from 'vitest';
import type { MySuggestionsResponse } from './generated/types.gen';
import { readSuggestionPage, reviewLabels, validHistory } from './suggestionStatus';

describe('suggestion service compatibility', () => {
  it('reads exact outcomes and enables guarded edits on an updated service', async () => {
    const reply = { response: new Response() };
    const read = vi.fn().mockResolvedValue(reply);
    const page = await readSuggestionPage(read, new AbortController().signal);
    expect(read.mock.calls).toEqual([[{ include_outcomes: true }]]);
    expect(page).toEqual({ reply, guarded: true });
  });

  it('retries only an unsupported read, omitting the option for the previous service', async () => {
    const previous = { response: new Response() };
    const read = vi
      .fn()
      .mockResolvedValueOnce({
        response: new Response(null, { status: 400 }),
        error: { error: 'invalid' },
      })
      .mockResolvedValueOnce(previous);
    const page = await readSuggestionPage(read, new AbortController().signal);
    expect(read.mock.calls).toEqual([[{ include_outcomes: true }], [{}]]);
    expect(page).toEqual({ reply: previous, guarded: false });
  });

  it.each([400, 401, 403, 409, 503])(
    'does not retry unrelated HTTP %i failures',
    async (status) => {
      const controller = new AbortController();
      const error = status === 400 ? 'context_changed' : 'invalid';
      const reply = { response: new Response(null, { status }), error: { error } };
      const read = vi.fn().mockResolvedValue(reply);
      expect((await readSuggestionPage(read, controller.signal)).reply).toBe(reply);
      expect(read).toHaveBeenCalledTimes(1);
    },
  );

  it('does not start an older read after navigating away', async () => {
    const controller = new AbortController();
    const read = vi.fn(async () => {
      controller.abort();
      return { response: new Response(null, { status: 400 }), error: { error: 'invalid' } };
    });
    await expect(readSuggestionPage(read, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(read).toHaveBeenCalledTimes(1);
  });
});

const timestamp = '2026-12-20T14:00:00Z';
const event = { state: 'reviewing' as const, updated_at: timestamp, reply: 'We are checking.' };
const idea = {
  suggestion_id: '7',
  message: 'Please widen the field',
  submitted_at: timestamp,
  history: [event],
};
const page: MySuggestionsResponse = {
  contract: 'companion-v1',
  context: {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  },
  suggestions: [idea],
  next_before_id: null,
};

describe('private suggestion history', () => {
  it('distinguishes work, delivery and declining a suggestion from legacy review states', () => {
    expect(reviewLabels).toMatchObject({
      in_progress: 'In progress',
      complete: 'Complete',
      not_doing: 'Not doing',
      resolved: 'Resolved',
    });
    for (const state of ['in_progress', 'complete', 'not_doing'] as const) {
      expect(
        validHistory({ ...page, suggestions: [{ ...idea, history: [{ ...event, state }] }] }),
      ).toBe(true);
    }
  });

  it('accepts only sender fields on a suggestion or status', () => {
    expect(validHistory(page)).toBe(true);
    for (const field of ['actor_sid', 'submitted_by', 'internal_note', 'linked_to', 'request']) {
      const extra = { [field]: 'Private data' };
      expect(validHistory({ ...page, suggestions: [{ ...idea, ...extra }] })).toBe(false);
      expect(
        validHistory({ ...page, suggestions: [{ ...idea, history: [{ ...event, ...extra }] }] }),
      ).toBe(false);
    }
  });
  it('bounds updates and refuses repeated entries or invalid cursors', () => {
    expect(validHistory({ ...page, suggestions: [{ ...idea, history: [] }] })).toBe(true);
    expect(validHistory({ ...page, suggestions: [idea, idea] })).toBe(false);
    expect(
      validHistory({ ...page, suggestions: [{ ...idea, history: Array(11).fill(event) }] }),
    ).toBe(false);
    expect(validHistory({ ...page, next_before_id: '8' })).toBe(false);
    expect(validHistory(page, '7')).toBe(false);
  });
});
