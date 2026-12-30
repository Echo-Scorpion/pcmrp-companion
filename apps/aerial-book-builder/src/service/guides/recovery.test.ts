import { expect, it } from 'vitest';
import { sections } from './guide';
import { guides } from './library';
import { helpRequest, recoveryTopics } from './recovery';

it('offers at least one reviewed way to recover on every page', () => {
  const pages = new Set(
    recoveryTopics.map((topic) => guides.find((g) => g.id === topic.guide)?.page),
  );
  expect([...pages].sort()).toEqual(Object.keys(sections).sort());
});

it('opens one reviewed step per recovery category and ignores other event fields', () => {
  expect(new Set(recoveryTopics.map((topic) => topic.key)).size).toBe(recoveryTopics.length);
  for (const topic of recoveryTopics) {
    const guide = guides.find((g) => g.id === topic.guide);
    expect(
      guide?.steps.filter(([heading]) => heading === topic.step),
      topic.key,
    ).toHaveLength(1);
    expect(helpRequest({ recovery: topic.key, query: 'untrusted', action: 'retry' })).toEqual({
      query: '',
      recovery: topic,
    });
  }
});

it('shows employees how to request access before showing manager-only actions', () => {
  const { recovery } = helpRequest({ recovery: 'purchase-access' });
  expect(recovery?.step).toBe('Check your own access');
  const guide = guides.find((entry) => entry.id === recovery?.guide);
  expect(guide?.steps[0][0]).toBe(recovery?.step);
  expect(guide?.steps[0][1]).toContain('user manager');
});

it('falls back to local browsing for unknown recovery categories', () => {
  for (const recovery of ['unreviewed', 'constructor', '__proto__', {}, ['lost-order'], null, 1]) {
    expect(helpRequest({ recovery, query: 'raw message' })).toEqual({ query: '' });
  }
  expect(helpRequest({ pageOnly: true })).toEqual({ query: '', pageOnly: true });
  expect(helpRequest({ query: 'x'.repeat(255) }).query).toHaveLength(160);
});
