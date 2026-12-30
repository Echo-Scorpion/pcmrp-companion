import { describe, expect, it } from 'vitest';
import type { MySuggestionsResponse } from './generated/types.gen';
import { validHistory } from './suggestionStatus';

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
