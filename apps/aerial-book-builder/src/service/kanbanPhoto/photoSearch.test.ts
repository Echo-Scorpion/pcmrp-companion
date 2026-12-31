import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CardImages, PhotoSource } from './CardImages';
import { sidecarCall } from '../../hooks/useSidecar';
import type { LeanOwner } from '../leanClient';
import { LeanCommands } from '../leanCommands';
import { attachPhoto, creditFor, normalizeWords, openSearch, searchPhotos } from './photoSearch';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const ipc = vi.mocked(sidecarCall);
const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '12345678-0000-4000-8000-000000000001',
};
const owner: LeanOwner = {
  commands: new LeanCommands(),
  context,
  supervise: true,
  purchasing: false,
  procedures: false,
  valid: () => true,
  lost: vi.fn(),
};
const contact = 'https://utembuckets.com/contact/';
const signal = new AbortController().signal;
const query = 'steel washer';
const choice = {
  id: 123,
  title: 'Steel washer',
  creator: 'Public Workshop',
  data: '/9j/2Q==',
  mime: 'image/jpeg' as const,
};
const response = {
  context,
  contact,
  query,
  offset: 0,
  items: [choice],
  next_offset: 6,
  skipped: false,
};
beforeEach(() => {
  ipc.mockReset();
});

describe('public Kanban photos', () => {
  it('keeps the editor local until requested and shows source details without an external image load', () => {
    const render = (active: LeanOwner) =>
      renderToStaticMarkup(
        createElement(CardImages, {
          owner: active,
          choose: vi.fn(),
          reading: vi.fn(),
          verify: vi.fn(),
        }),
      );
    const initial = render(owner);
    expect(initial).toContain('Search public images');
    expect(initial).toContain('Reuse a saved photo');
    expect(initial).toContain('type="file"');
    expect(initial).not.toMatch(/Public search words|https:\/\/commons\.wikimedia/);
    expect(render({ ...owner, supervise: false })).not.toContain('Search public images');
    expect(render({ ...owner, valid: () => false })).not.toContain('Search public images');
    const photo = attachPhoto(choice, 'Ring washer', true);
    const credit = renderToStaticMarkup(createElement(PhotoSource, { photo }));
    expect(credit).toContain('Public Workshop');
    expect(credit).toContain('https://commons.wikimedia.org/?curid=123');
    expect(credit).toContain('creativecommons.org/publicdomain/zero/1.0');
    expect(credit).not.toContain('src=');
    expect(ipc).not.toHaveBeenCalled();
  });
  it('requires the matching deployment contact, page and an active selection for every request', async () => {
    const configured = 'https://workshop.org/contact-us/';
    ipc.mockResolvedValueOnce({ ...response, contact: configured, offset: 6, next_offset: 12 });
    const another = await searchPhotos(owner, query, 6, true, configured, signal);
    expect(another.next_offset).toBe(12);
    ipc.mockResolvedValueOnce({ ...response, contact: 'https://staff.workshop.org/contact-us/' });
    await expect(openSearch(owner, signal)).rejects.toThrow();
    ipc.mockRejectedValueOnce('card-image-rate');
    await expect(searchPhotos(owner, query, 0, true, contact, signal)).rejects.toThrow(/paused/);
    const pending = new AbortController();
    ipc.mockImplementationOnce(async () => {
      pending.abort();
      return response;
    });
    await expect(searchPhotos(owner, query, 0, true, contact, pending.signal)).rejects.toThrow();
    expect(ipc).toHaveBeenCalledTimes(4);
  });
  it('requires opt in and rejects internal-looking IDs, URLs, operators, pasted customer numbers and overlong terms', async () => {
    expect(normalizeWords('  Steel   WASHER ')).toBe(query);
    for (const words of [
      '',
      'P-10031',
      '42',
      'contact@example.org',
      'SKU/ORDER',
      '|test',
      'a b c d e f',
      'x'.repeat(32),
      'aaa\npart',
      'https://example.org',
      'line 3',
    ]) {
      expect(normalizeWords(words)).toBeNull();
      await expect(searchPhotos(owner, words, 0, true, contact, signal)).rejects.toThrow();
    }
    await expect(searchPhotos(owner, query, 0, false, contact, signal)).rejects.toThrow();
    await expect(searchPhotos(owner, query, 120, true, contact, signal)).rejects.toThrow();
    await expect(
      searchPhotos(owner, query, 0, true, 'https://bad.invalid/secret?q=x', signal),
    ).rejects.toThrow();
    await expect(openSearch({ ...owner, supervise: false }, signal)).rejects.toThrow();
    await expect(
      searchPhotos({ ...owner, valid: () => false }, query, 0, true, contact, signal),
    ).rejects.toThrow();
    await expect(
      searchPhotos(owner, query, 0, true, contact, AbortSignal.abort()),
    ).rejects.toThrow();
    expect(ipc).not.toHaveBeenCalled();
  });
  it('checks the public contact before each deliberate request and passes only the isolated command', async () => {
    ipc.mockResolvedValueOnce({ context, contact }).mockResolvedValueOnce(response);
    expect(await openSearch(owner, signal)).toEqual(contact);
    expect(ipc).toHaveBeenCalledExactlyOnceWith('service.kanban.image-search', {
      expected_context: context,
      command: { action: 'details' },
    });
    const page = await searchPhotos(owner, query, 0, true, contact, signal);
    expect(page.items).toEqual([choice]);
    expect(ipc).toHaveBeenLastCalledWith('service.kanban.image-search', {
      expected_context: context,
      command: { action: 'search', contact, terms: { query, offset: 0, consent: true } },
    });
  });
  it('never uses stale, switched or mismatched responses and hides provider error details', async () => {
    for (const invalid of [
      { context: { ...context, actor_sid: 'OTHER' } },
      { contact: 'https://example.org/' },
      { offset: 99 },
      { query: 'other words' },
      { items: [choice, choice] },
      { items: [{ ...choice, data: '<html>' }] },
      { items: [{ ...choice, mime: 'text/html' }] },
      { items: [{ ...choice, license: 'CC BY-SA' }] },
      { items: [{ ...choice, source_url: 'https://other.invalid/image' }] },
      { next_offset: 0 },
      { items: [{ ...choice, creator: '<u>unsafe</u>' }] },
      { items: [{ ...choice, id: -1 }] },
    ]) {
      ipc.mockResolvedValueOnce({ ...response, ...invalid });
      await expect(searchPhotos(owner, query, 0, true, contact, signal)).rejects.toThrow();
    }
    ipc.mockRejectedValueOnce(new Error('Unexpected internal path c:\\private\\part-code'));
    await expect(searchPhotos(owner, query, 0, true, contact, signal)).rejects.not.toThrow(
      /private|part-code/,
    );
    let valid = true;
    ipc.mockImplementationOnce(async () => {
      valid = false;
      return response;
    });
    await expect(
      searchPhotos({ ...owner, valid: () => valid }, query, 0, true, contact, signal),
    ).rejects.toThrow();
  });
  it('records a bounded source and creator without retaining a local filename or thumbnail URL', () => {
    expect(creditFor(attachPhoto(choice, '', true))?.caption).toBe(choice.title);
    expect(() => attachPhoto(choice, '', false)).toThrow();
    expect(() => attachPhoto(choice, 'Steel ring', false)).toThrow();
    expect(() => attachPhoto(choice, 'Steel\u200bring', true)).toThrow();
    expect(creditFor(attachPhoto(choice, 'Steel\u00a0ring', true))?.caption).toBe('Steel ring');
    const attached = attachPhoto(choice, 'Steel ring', true);
    expect(attached.alt.length).toBeLessThanOrEqual(96);
    expect(attached.alt).toContain('CC0');
    expect(creditFor(attached)).toMatchObject({
      id: 123,
      caption: 'Steel ring',
      creator: 'Public Workshop',
      source: 'https://commons.wikimedia.org/?curid=123',
    });
    expect(creditFor({ ...attached, alt: 'Ordinary user photo' })).toBeNull();
    expect(creditFor({ ...attached, alt: 'Fake [CC0 Commons #2] https://example.org' })).toBeNull();
    expect(Object.keys(attached).sort()).toEqual(['alt', 'data', 'mime']);
  });
});
