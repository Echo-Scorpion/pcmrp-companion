import { describe, expect, it, vi } from 'vitest';
import {
  languageProfile,
  readChoice,
  writeChoice,
  languageRequest,
  confirmLanguage,
} from './preference';

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const profile = context.instance_id + '/' + context.actor_sid;
const access = {
  context,
  personal_settings: {
    menu_revision: null,
    default_menu: null,
    language_available: true,
    interface_language: 'es' as const,
    language_revision: '3',
  },
};

describe('interface preferences', () => {
  it('reads an additional signed language without changing the original fallback or accepting a contradictory reply', () => {
    const signed = {
      ...access,
      personal_settings: {
        ...access.personal_settings,
        interface_language: 'en' as const,
        supports_additional_languages: true as const,
        interface_locale: 'ar' as const,
      },
    };
    const value = languageProfile(profile, 'service', signed);
    expect(value).toMatchObject({ language: 'ar', signed: true, expanded: true, revision: '3' });
    expect(languageRequest(value, 'km').body).toEqual({
      language: 'km',
      expected_revision: '3',
      expected_context: context,
    });
    expect(() => languageRequest(languageProfile(profile, 'service', access), 'km')).toThrow();
    for (const update of [
      { supports_additional_languages: undefined },
      { interface_language: 'es' as const },
      { language_revision: null },
    ]) {
      expect(
        languageProfile(profile, 'service', {
          ...signed,
          personal_settings: { ...signed.personal_settings, ...update },
        }).key,
      ).toBeUndefined();
    }
    const local = languageProfile(profile, 'practice', signed);
    const storage = { getItem: vi.fn(() => 'my'), setItem: vi.fn() };
    expect(readChoice(local, storage)).toBe('my');
    expect(writeChoice(local, 'fil', storage)).toBe(true);
    expect(storage.setItem).toHaveBeenCalledWith(local.key, 'fil');
  });
  it('keeps each employee, connection and practice choice separate', () => {
    const signed = languageProfile(profile, 'service', access);
    expect(signed).toMatchObject({ signed: true, language: 'es', revision: '3' });
    expect(languageProfile(profile, 'practice', access)).toMatchObject({
      signed: false,
      language: 'en',
    });
    expect(languageProfile(profile, 'preview', access).key).not.toBe(signed.key);
    expect(languageProfile(profile + '2', 'service', access).key).toBeUndefined();
    expect(languageProfile(undefined, 'service', access).key).toBeUndefined();
    expect(languageProfile(profile, 'service', null).key).toBeUndefined();
    for (const settings of [
      { language_available: false },
      { language_revision: '01' },
      { language_revision: null },
    ]) {
      expect(
        languageProfile(profile, 'service', {
          ...access,
          personal_settings: { ...access.personal_settings, ...settings },
        }).signed,
      ).toBe(false);
    }
  });

  it('does not adopt someone else’s language or let a local choice override a signed preference', () => {
    const legacy = languageProfile(profile, 'service', { ...access, personal_settings: null });
    const storage = { getItem: vi.fn(() => 'es'), setItem: vi.fn() };
    expect(readChoice(legacy, storage)).toBe('es');
    expect(
      readChoice(
        languageProfile(profile, 'service', {
          ...access,
          personal_settings: { ...access.personal_settings, interface_language: 'en' },
        }),
        storage,
      ),
    ).toBe('en');
    expect(storage.getItem).toHaveBeenCalledTimes(1);
    expect(writeChoice(legacy, 'en', storage)).toBe(true);
    expect(storage.setItem).toHaveBeenCalledExactlyOnceWith(legacy.key, 'en');
    storage.getItem.mockImplementationOnce(() => {
      throw Error();
    });
    storage.setItem.mockImplementationOnce(() => {
      throw Error();
    });
    expect(readChoice(legacy, storage)).toBe('en');
    expect(writeChoice(legacy, 'es', storage)).toBe(false);
  });

  it('binds the command and revision to the current account and rejects stale or cross-user receipts', () => {
    const choice = languageProfile(profile, 'service', access);
    const command = languageRequest(choice, 'en');
    expect(command.body).toEqual({
      expected_context: context,
      expected_revision: '3',
      language: 'en',
    });
    const data = { contract: 'companion-v1' as const, context, revision: '4' };
    expect(confirmLanguage(command, data)).toBe(true);
    expect(confirmLanguage(command, { ...data, revision: '3' })).toBe(false);
    expect(confirmLanguage(command, { ...data, revision: '5' })).toBe(false);
    expect(
      confirmLanguage(command, {
        ...data,
        context: { ...context, actor_sid: context.actor_sid + '2' },
      }),
    ).toBe(false);
    expect(() => languageRequest(languageProfile(profile, 'practice', access), 'en')).toThrow();
  });
});
